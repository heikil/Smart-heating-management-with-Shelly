/*
Created by Leivo Sepp, 2024-2025
Licensed under the MIT License
https://github.com/LeivoSepp/Smart-heating-management-with-Shelly
 
This Shelly script is designed to retrieve energy market prices from Elering and
activate heating during the most cost-effective hours each day, employing various algorithms. 
 
1. Dynamic calculation of heating time for the next day based on weather forecasts.
2. Division of heating into time periods, with activation during the cheapest hour within each period.
3. Utilization of min-max price levels to maintain the Shelly system consistently on or off.
The script executes daily after 21:45 to establish heating timeslots for the following day.
*/

/* Electricity transmission fees (EUR/MWh) excluding VAT.
Elektrilevi https://elektrilevi.ee/en/vorguleping/vorgupaketid/eramu 
Imatra https://imatraelekter.ee/vorguteenus/vorguteenuse-hinnakirjad/
*/
function pack() {
    return {
        VORK1: { dRt: 77.2, nRt: 77.2, dMRt: 77.2, hMRt: 77.2 },
        VORK2: { dRt: 60.7, nRt: 35.1, dMRt: 60.7, hMRt: 35.1 },
        VORK4: { dRt: 36.9, nRt: 21, dMRt: 36.9, hMRt: 21 },
        VORK5: { dRt: 52.9, nRt: 30.3, dMRt: 81.8, hMRt: 47.4 },
        PARTN24: { dRt: 60.7, nRt: 60.7, dMRt: 60.7, hMRt: 60.7 },
        PARTN24PL: { dRt: 38.6, nRt: 38.6, dMRt: 38.6, hMRt: 38.6 },
        PARTN12: { dRt: 72.4, nRt: 42, dMRt: 72.4, hMRt: 42 },
        PARTN12PL: { dRt: 46.4, nRt: 27.1, dMRt: 46.4, hMRt: 27.1 },
        NONE: { dRt: 0, nRt: 0, dMRt: 0, hMRt: 0 },
    }
}
// Low-level helpers to parse Elering JSON text with minimal allocations
// Kept at top-level so they are not re-created on every HTTP callback.
function readNum(s, i) {
    var L = s.length;
    // skip to number start
    while (i < L) {
        var c = s.charCodeAt(i);
        if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) break; // 0-9, -, +, .
        i++;
    }
    if (i >= L) return null;
    var start = i;
    while (i < L) {
        var c2 = s.charCodeAt(i);
        // digits, sign, dot, exponent letters
        if ((c2 >= 48 && c2 <= 57) || c2 === 45 || c2 === 43 || c2 === 46 || c2 === 101 || c2 === 69) {
            i++;
        } else break;
    }
    var num = parseFloat(s.substring(start, i));
    if (isNaN(num)) return null;
    return { num: num, pos: i };
}

// Parse the Elering JSON response text and return an array of [timestamp, price+fee].
// This scans the text and extracts only needed numeric values, avoiding a full JSON.parse().
function parseEleringPrices(body) {
    var raw = [];
    if (!body || body.length === 0) return raw;
    var pos = 0;
    var tKey = "\"timestamp\"";
    var pKey = "\"price\"";
    while (true) {
        var p = body.indexOf(tKey, pos);
        if (p < 0) break;
        var colon = body.indexOf(':', p + tKey.length);
        if (colon < 0) break;
        var r = readNum(body, colon + 1);
        if (!r) break;
        var ts = r.num;
        pos = r.pos;
        var p2 = body.indexOf(pKey, pos);
        if (p2 < 0) break;
        var colon2 = body.indexOf(':', p2 + pKey.length);
        if (colon2 < 0) break;
        var r2 = readNum(body, colon2 + 1);
        if (!r2) break;
        var pr = r2.num;
        pos = r2.pos;
        raw.push([ts, pr + fFee(ts)]);
    }
    return raw;
}
/****** INITIAL SETTINGS ******/
/* 
After the initial run, all user settings are stored in the Shelly 1) KVS or 2) Virtual components (in case virtual components are supported).
To modify user settings, you’ll need to access the Shelly KVS via: Menu → Advanced → KVS on the Shelly web page.
Once you’ve updated the settings, restart the script to apply the changes or wait for the next scheduled run.
 
timePeriod: Heating Period is the time during which heating time is calculated. (0 -> only min-max price used, 24 -> period is one day).
heatingTime: Heating Time is the duration of the cheapest hours within a Heating Period when the heating system is activated. or duration of heating in a day in case of internet connection failure.
isFcstUsed: true/false - Using weather forecast to calculate heating duration.
*/
let c = {
    tPer: 24,       // KVS:TimePeriod VC:Heating Period (h) 24/12/6/0
    hTim: 10,       // KVS:HeatingTime VC:Heating Time (h/period)
    isFc: false,    // KVS:IsForecastUsed VC:Forecast Heat
    pack: "VORK2",  // KVS:EnergyProvider VC:Network Package (NONE, VORK1, VORK2, VORK4, VORK5, PARTN24, PARTN24PL, PARTN12, PARTN12PL)
    lowR: 1,        // KVS:AlwaysOnPrice VC:Heat On (min price) (EUR/MWh)
    higR: 300,      // KVS:AlwaysOffPrice VC:Heat Off (max price) (EUR/MWh)
    Inv: false,     // KVS:InvertedRelay VC:Inverted Relay
    rId: 0,         // KVS:RelayId VC: N/A, always first relay (0)
    cnty: "ee",     // KVS:Country VC:Market Price Country (ee, fi, lv, lt)
    hCur: 0,        // KVS:HeatingCurve VC:Heating Curve
    tmr: 60,        // Default timer
    pFac: 0.5,      // Power factor
    mnKv: false,    // Forcing script to KVS mode (true) or Virtual components mode (false)
    dbgT: false,    // KVS:DebugTomorrow VC:Debug Tomorrow (fetch next day's prices)
}
/****** PROGRAM INITIAL SETTINGS ******/

let s = {
    last: 0,        // KVS:LastCalculation Last calculation timestamp
    exSc: 0,        // KVS:ExistingSchedule Existing heating schedule
    vers: 0,        // KVS:Version
}

/*
Heating time dependency on heating curve and outside temperature for 24h and 12h (power factor 0.5).
 
    |   ------   24h heating curve   ------   |  
°C  |-10  -8  -6  -4  -2  0   2   4   6   8   10
_________________________________________________
17  | 0   0   0   0   0   0   0   0   0   0   0
15  | 0   0   0   0   0   0   0   2   4   6   8
10  | 0   0   0   0   0   1   3   5   7   9   11
5   | 0   0   0   0   1   3   5   7   9   11  13
0   | 0   0   0   2   4   6   8   10  12  14  16
-5  | 0   0   2   4   6   8   10  12  14  16  18
-10 | 1   3   5   7   9   11  13  15  17  19  21
-15 | 3   5   7   9   11  13  15  17  19  21  23
-20 | 6   8   10  12  14  16  18  20  22  24  24
-25 | 8   10  12  14  16  18  20  22  24  24  24
 
    |   -------   12h heating curve   -------   |
°C  |-10  -8  -6  -4  -2  0   2   4   6   8   10
_________________________________________________
17  | 0   0   0   0   0   0   0   0   0   0   0
15  | 0   0   0   0   0   0   0   1   2   3   4
10  | 0   0   0   0   0   1   2   3   4   5   6
5   | 0   0   0   0   1   2   3   4   5   6   7
0   | 0   0   0   1   2   3   4   5   6   7   8
-5  | 0   0   1   2   3   4   5   6   7   8   9
-10 | 1   2   3   4   5   6   7   8   9   10  11
-15 | 2   3   4   5   6   7   8   9   10  11  12
-20 | 3   4   5   6   7   8   9   10  11  12  12
-25 | 4   5   6   7   8   9   10  11  12  12  12
 
Forecast temp °C is "feels like": more information here: https://en.wikipedia.org/wiki/Apparent_temperature
*/

let _ = {
    hTim: 0,       //heating time
    cPer: 0,       //number of periods
    tsPr: '',       //timestamp for prices
    tsFc: '',       //timestamp for forecast
    freq: 300,      //frequency of script execution in seconds (5 min)
    isLp: false,    //loop flag
    updD: 45 + Math.floor(Math.random() * 6),       //delay for server requests (45-50min)
    sId: Shelly.getCurrentScriptId(),               //script ID
    pId: "Id" + Shelly.getCurrentScriptId() + ": ", //print ID
    scId: '',       //schedule ID
    manu: false,    //manual heating flag
    prov: "None",   //network provider name
    newV: 4.7,      //new script version
    sdOk: false,    //system data OK
    cdOk: false,    //configuration data OK
    dbTm: true,   // debug: fetch tomorrow prices (15-min slots)
    rtry: 0,      // retry counter for API failures
};
let cntr = 0;    //counter for async functions

/*
Short variable name mappings (keeps names <= 4 chars to follow earlier convention):
 slotsPerHour   -> sPHr
 slotsPerPeriod -> sPPr
 numSlotsToHeat -> nSlt
 times          -> tims
 uniqueTimes    -> uTms
 entry          -> ent
 _.scIds        -> _.scs
*/

function dtVc() {
    // Stub: virtual components are not used in KVS-only deployments.
    // Returning an empty array saves memory on Gen2 devices while keeping
    // the function available for compatibility.
    return [];
}

function strt() {
    sAut();
    gKvs();
}
/* set the script to sart automatically on boot */
function sAut() {
    if (!Shelly.getComponentConfig("script", _.sId).enable) {
        Shelly.call('Script.SetConfig', { id: _.sId, config: { enable: true } },
            function (res, err, msg) {
                if (err != 0) {
                    print(_.pId, "Heating script autostart is not enabled.", msg);
                }
            });
    }
}

// check if Shelly supports Virtual components
function isVC() {
    const info = Shelly.getDeviceInfo();

    if (c.mnKv === true) {
        print(_.pId, "ManualKVS=true → forcing KVS mode");
        return false;
    }

    // Gen4 ja Gen3 OK; Gen2 ainult Pro + min FW 1.4.3
    const gen2ok = (info.gen === 2 && (info.app || "").substring(0, 3) === "Pro" && verC('1.4.3', info.ver));
    return (info.gen === 4 || info.gen === 3 || gen2ok);
}
// compare Shelly FW versions
function verC(old, newV) {
    const oldP = old.split('.');
    const newP = newV.split('.');
    for (var i = 0; i < newP.length; i++) {
        let a = ~~newP[i]; // parse int
        let b = ~~oldP[i]; // parse int
        if (a > b) return true;
        if (a < b) return false;
    }
    return false;
}
// Get KVS ConfigurationData into memory
function memC(dt) {
    c.tPer = dt.tper;
    c.hTim = dt.htim;
    c.isFc = dt.fcst === 1;
    c.pack = dt.pack;
    c.lowR = dt.lowp;
    c.higR = dt.higp;
    c.Inv = dt.invr === 1;
    c.rId = dt.rlay;
    c.cnty = dt.cntr;
    c.hCur = dt.hcur;
    c.mnKv = dt.mkvs === 1;
    c.dbgT = dt.dbgt === 1;
    return c;
}
// ConfigurationData data to KVS store
function kvsC() {
    let cdat = {};
    cdat.tper = c.tPer;
    cdat.htim = c.hTim;
    cdat.fcst = c.isFc ? 1 : 0;
    cdat.pack = c.pack;
    cdat.lowp = c.lowR;
    cdat.higp = c.higR;
    cdat.invr = c.Inv ? 1 : 0;
    cdat.rlay = c.rId;
    cdat.cntr = c.cnty;
    cdat.hcur = c.hCur;
    cdat.mkvs = c.mnKv ? 1 : 0;
    cdat.dbgt = c.dbgT ? 1 : 0;
    return cdat;
}
// Get KVS SystemData into memory
function memS(dt) {
    // Normalize ExistingSchedule to always be an array for reliable deletion logic
    var ex = dt.ExistingSchedule;
    if (ex === null || ex === undefined) {
        s.exSc = [];
    } else if (Array.isArray(ex)) {
        s.exSc = ex;
    } else if (typeof ex === 'number') {
        s.exSc = [ex];
    } else if (typeof ex === 'string') {
        // try to parse JSON stringified arrays or numbers
        try {
            var parsed = JSON.parse(ex);
            if (Array.isArray(parsed)) s.exSc = parsed;
            else if (typeof parsed === 'number') s.exSc = [parsed];
            else s.exSc = [];
        } catch (e) {
            // fallback: treat comma separated list or single id
            if (ex.indexOf(',') >= 0) {
                var parts = ex.split(',');
                var ids = [];
                for (var i = 0; i < parts.length; i++) {
                    var v = parseInt(parts[i], 10);
                    if (!isNaN(v)) ids.push(v);
                }
                s.exSc = ids;
            } else {
                var v2 = parseInt(ex, 10);
                s.exSc = isNaN(v2) ? [] : [v2];
            }
        }
    } else {
        s.exSc = [];
    }
    s.vers = dt.Version;
    return s;
}
// SystemData data to KVS store
function kvsS() {
    let sdat = {};
    sdat.LastCalculation = s.last;
    sdat.ExistingSchedule = s.exSc;
    sdat.Version = s.vers;
    return sdat;
}
// Get KVS ConfigurationData and SystemData
function gKvs() {
    cntr = 2;
    Shelly.call('KVS.Get', { key: "SmartHeatingConf" + _.sId },
        function (res, err) {
            cntr--;
            if (err !== 0) {
                // Failed to get ConfigurationData
                return;
            }
            c = memC(JSON.parse(res.value));
            _.cdOk = true;
        });

    Shelly.call('KVS.Get', { key: "SmartHeatingSys" + _.sId },
        function (res, err) {
            cntr--;
            if (err !== 0) {
                // Failed to get SystemData
                return;
            }
            s = memS(JSON.parse(res.value));
            _.sdOk = true;
        });
    wait(inst);
}

// Select running mode like KVS or Virtual components
function inst() {
    // Virtual components removed to reduce memory usage on Gen2 devices.
    // Always run in KVS mode.
    print(_.pId, "Forcing KVS mode (virtual components disabled)");
    tKvs();
}

// Store configuration data to KVS
function tKvs() {
    Shelly.call("KVS.set", { key: "SmartHeatingConf" + _.sId, value: JSON.stringify(kvsC()) },
        function (res, err, msg) {
            if (err !== 0) {
                console.log(_.pId, "Configuration not stored in KVS:", err, msg);
            } else {
                console.log(_.pId, "Configuration settings stored in KVS");
            }
        }
    );
    main();
}

// Get all virtual components and delete them all before new installation
function gVc() {
    // Virtual components are disabled in this KVS-only build. This function is a no-op.
    print(_.pId, "gVc skipped: virtual components disabled");
    wait(sGrp);
}

// Delete all virtual components for new installation only
function dVc(vCom) {
    if (cntr < 6 - 1) {
        for (let i = 0; i < 1 && i < vCom.length; i++) {
            let key = vCom.splice(0, 1)[0].key;
            cntr++;
            Shelly.call("Virtual.Delete", { key: key },
                function (res, err, msg) {
                    if (err === 0) {
                        print(_.pId, "Clean Virtual Components");
                    } else {
                        print(_.pId, "Virtual component is not deleted: " + msg);
                    }
                    cntr--;
                }
            );
        }
    }
    if (vCom.length > 0) {
        Timer.set(1000, false, dVc, vCom);
    } else {
        wait([aVc, dtVc()]);
    }
}

// Add all new virtual components
function aVc(vCom) {
    if (cntr < 6 - 1) {
        for (let i = 0; i < 1 && i < vCom.length; i++) {
            let comp = vCom.splice(0, 1)[0];
            cntr++;
            Shelly.call("Virtual.Add", { type: comp.type, id: comp.id, config: comp.config },
                function (res, err, msg) {
                    if (err === 0) {
                        print(_.pId, "Added new virtual component: " + res.id);
                    } else {
                        print(_.pId, "Virtual component is not added: " + msg);
                    }
                    cntr--;
                }
            );
        }
    }
    if (vCom.length > 0) {
        Timer.set(1000, false, aVc, vCom);
    } else {
        wait(sGrp);
    }
}

// Add virtual components to group
function sGrp() {
    let gCnf = {
        id: 200,
        value: [
            "enum:200",
            "number:200",
            "boolean:200",
            "number:203",
            "enum:201",
            "number:201",
            "number:202",
            "boolean:201",
            "enum:202"
        ]
    };
    Shelly.call("Group.Set", gCnf, function (res, err, msg) {
        if (err !== 0) {
            print(_.pId, "Group config is not set: " + msg);
        }
    });
    rVc();
}

// Read all virtual components and store the values to memory
function rVc() {
    cntr++;
    let mpVC = [
        ["tPer", "enum:200"],
        ["hTim", "number:200"],
        ["isFc", "boolean:200"],
        ["pack", "enum:201"],
        ["lowR", "number:201"],
        ["higR", "number:202"],
        ["Inv", "boolean:201"],
        ["cnty", "enum:202"],
        ["hCur", "number:203"],
    ];
    Shelly.call("Shelly.GetComponents", { dynamic_only: true, include: ["status"] },
        function (res, err) {
            if (err === 0) {
                let comp = res.components;
                res = null;
                if (comp && comp.length > 0) {
                    for (let i = 0; i < mpVC.length; i++) {
                        for (let j = 0; j < comp.length; j++) {
                            if (mpVC[i][1] === comp[j].key) {
                                c[mpVC[i][0]] = comp[j].status.value;
                                break;
                            }
                        }
                    }

                }
            }
            cntr--;
        });
    wait(main);
}

// Main script where all the logic starts.
function main() {
    _.rtry = 0;  // reset retry counter on new attempt
    _.cPer = c.tPer <= 0 ? 0 : Math.ceil((24 * 100) / (c.tPer * 100));  //number of periods in a day
    _.hTim = c.hTim > c.tPer ? c.tPer : c.hTim;                         //heating time can't be more than the period
    //check if Shelly has time
    if (!isTm) {
        hErr("Shelly has no time");
        return;
    }
    // set the network provider
    if (c.pack.substring(0, 4) == "VORK") {
        _.prov = "Elektlevi";
    } else if (c.pack.substring(0, 4) == "PART") {
        _.prov = "Imatra";
    }
    print(_.pId, "Network provider: ", _.prov, c.pack);

    // If weather forecast is used for heating hours
    if (c.isFc && c.tPer > 0) {
        gFcs();
    } else {
        gEle();
    }
}

// Get Open-Meteo min and max "feels like" temperatures
function gFcs() {
    const lat = JSON.stringify(Shelly.getComponentConfig("sys").location.lat);
    const lon = JSON.stringify(Shelly.getComponentConfig("sys").location.lon);
    let url = "https://api.open-meteo.com/v1/forecast?hourly=apparent_temperature&timezone=auto&forecast_days=1&forecast_hours=";
    url = url + c.tPer + "&latitude=" + lat + "&longitude=" + lon;
    print(_.pId, "Forecast query: ", url)
    Shelly.call("HTTP.GET", { url: url, timeout: 5, ssl_ca: "*" }, function (res, err) {
        url = null;
        if (err != 0 || res === null || res.code != 200) {
            hErr("Get forecast HTTP.GET error, check again in " + _.freq / 60 + " min.");
            return;
        }
        //open-meteo json response to get 6h, 12h or 24h temperatures
        const temp = JSON.parse(res.body)["hourly"]["apparent_temperature"];
        res = null;
        let sumT = 0;
        for (let i = 0; i < temp.length; i++) {
            sumT += temp[i];
        }

        const tFcs = Math.ceil(sumT / c.tPer);      //AVG and round temperature up
        _.tsFc = Math.floor(Date.now() / 1000.0);   //store the timestamp into memory
        print(_.pId, "We got weather forecast from Open Meteo at ", new Date().toString());

        // calculating heating hours
        const maxT = 16;                            //max temperature for the forecast
        let fcTm = ((maxT - tFcs) * (c.pFac - 1) + (maxT - tFcs + c.hCur * 2 - 2)); //the main heating time calculation algorithm
        fcTm = fcTm < 0 || tFcs > maxT ? 0 : fcTm;  //heating time can't be negative
        _.hTim = Math.floor(fcTm / _.cPer);         //heating time per period (round-down heating time)
        _.hTim = _.hTim > c.tPer ? c.tPer : _.hTim; //heating time can't be more than the period
        _.hTim = _.hTim < c.hTim ? c.hTim : _.hTim; //heating time can't be less than the user setting 

        print(_.pId, "Temperture forecast width windchill is ", tFcs, " °C, and heating enabled for ", _.hTim, " hours.");
        gEle();
    });
}
// Get electricity market price CSV file from Elering
function gEle() {
    // set the date range for Elering query using a 22:00 -> 22:00 local window
    var epch = Shelly.getComponentStatus("sys").unixtime;
    // local epoch (seconds) = device epoch + timezone offset
    var lEpch = epch + gTz();
    var lNow = new Date(lEpch * 1000);
    // Compute local midnight epoch (seconds) for current local day by integer division
    var lMidEp = Math.floor(lEpch / 86400) * 86400;
    // compute local 22:00 start epoch (seconds). If current local time is >= 21:00, use today 22:00, else use yesterday 22:00
    var sLEp;
    if (lNow.getHours() >= 21) {
        sLEp = lMidEp + 22 * 3600; // today 22:00 local
    } else {
        sLEp = lMidEp - 24 * 3600 + 22 * 3600; // yesterday 22:00 local
    }
    var eLEp = sLEp + 24 * 3600;
    // If debug tomorrow, shift to next day's window
    if (c.dbgT) {
        sLEp += 24 * 3600;
        eLEp += 24 * 3600;
    }
    // convert local start/end to UTC epoch seconds expected by API (subtract timezone offset)
    var sUEp = sLEp - gTz();
    var eUEp = eLEp - gTz();
    var dtSt = new Date(sUEp * 1000).toISOString().slice(0, 16) + "Z";
    var dtEn = new Date(eUEp * 1000).toISOString().slice(0, 16) + "Z";
    if (c.dbgT) {
        var mode = c.dbgT ? "tomorrow" : "today";
        print(_.pId, "Debug mode: fetching local 22:00->22:00 window for", mode + ":", dtSt, "->", dtEn);
    }
    // Build Elering URL
    let url = "https://dashboard.elering.ee/api/nps/price?fields=";
    url += c.cnty + "&start=" + dtSt + "&end=" + dtEn;
    print(_.pId, "Elering query: ", url);

    Shelly.call("HTTP.GET", { url: url, timeout: 5, ssl_ca: "*" }, function (res, err) {
        url = null;
        if (err != 0 || res === null || res.code != 200 || !res.body) {
            hErr("Elering HTTP.GET error, check again in " + _.freq / 60 + " min.");
            return;
        }
        c.pack = (function(p){
            if (p==='VORK2') return { dRt:60.7, nRt:35.1, dMRt:60.7, hMRt:35.1 };
            if (p==='VORK1') return { dRt:77.2, nRt:77.2, dMRt:77.2, hMRt:77.2 };
            if (p==='VORK4') return { dRt:36.9, nRt:21,   dMRt:36.9, hMRt:21   };
            if (p==='VORK5') return { dRt:52.9, nRt:30.3, dMRt:81.8, hMRt:47.4 };
            if (p==='PARTN24') return { dRt:60.7, nRt:60.7, dMRt:60.7, hMRt:60.7 };
            if (p==='PARTN24PL') return { dRt:38.6, nRt:38.6, dMRt:38.6, hMRt:38.6 };
            if (p==='PARTN12') return { dRt:72.4, nRt:42,   dMRt:72.4, hMRt:42   };
            if (p==='PARTN12PL') return { dRt:46.4, nRt:27.1, dMRt:46.4, hMRt:27.1 };
            return { dRt:0, nRt:0, dMRt:0, hMRt:0 };
        })(c.pack);      //convert transfer fee to variable and load the data

        // Low-allocation JSON handling: scan the response text for timestamp/price pairs
        // to avoid creating a large parsed object that pushes memory over the limit.
        let body = res.body;
        res = null;
        if (!body || body.length === 0) {
            hErr("Elering response empty");
            return;
        }
        let raw = [];
        let eler = [];
        // Helper to read a number (int/float) starting at index i
        function readNum(s, i) {
            const L = s.length;
            // skip whitespace and any non-number leading characters
            while (i < L) {
                const c = s.charCodeAt(i);
                if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) break; // 0-9, -, +, .
                i++;
            }
            if (i >= L) return null;
            const start = i;
            while (i < L) {
                const c = s.charCodeAt(i);
                if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46 || c === 101 || c === 69) { // e/E for exponent
                    i++;
                } else break;
            }
            // substring of a few chars only (price/timestamp), cheap
            const num = parseFloat(s.substring(start, i));
            if (isNaN(num)) return null;
            return { num: num, pos: i };
        }
        // Scan the body for occurrences of "timestamp" then "price" and extract numbers
        let pos = 0;
        const tKey = "\"timestamp\"";
        const pKey = "\"price\"";
        while (true) {
            let p = body.indexOf(tKey, pos);
            if (p < 0) break;
            let colon = body.indexOf(':', p + tKey.length);
            if (colon < 0) break;
            let r = readNum(body, colon + 1);
            if (!r) break;
            const ts = r.num;
            pos = r.pos;
            // find price key after timestamp
            let p2 = body.indexOf(pKey, pos);
            if (p2 < 0) break;
            let colon2 = body.indexOf(':', p2 + pKey.length);
            if (colon2 < 0) break;
            let r2 = readNum(body, colon2 + 1);
            if (!r2) break;
            const pr = r2.num;
            pos = r2.pos;
            raw.push([ts, pr + fFee(ts)]);
        }
        // free the body string reference so GC can reclaim it sooner
        body = null;
        // Debug: show how many rows we got
        print(_.pId, "Elering rows:", raw.length);
        // Helper to process a validated raw price array (multiple of 24 entries)
        function processRaw(pr) {
            var slLen = 60; // default slot length in minutes
            if (pr.length > 1) {
                slLen = (pr[pr.length - 1][0] - pr[pr.length - 2][0]) / 60; // calculate actual slot length from data
            }
            var sPHr = 60 / slLen; // slotsPerHour -> sPHr
            _.tmr = slLen;
            //store the timestamp into memory
            _.tsPr = Math.floor(Date.now() / 1000.0);
            print(_.pId, "We got market prices from Elering ", new Date().toString(), "slot len:", slLen, "min");

            if (c.tPer <= 0) {
                // Calculate schedules based on alwaysOnLowPrice.
                for (var a = 0; a < pr.length; a++) {
                    var ts = pr[a][0];
                    var pric = pr[a][1];
                    var fee = fFee(ts);
                    if (pric - fee < c.lowR) { //if price - transferFee is less than min price
                        eler.push([ts, pric]);
                        print(_.pId, "Energy price ", pric - fee, " EUR/MWh at ", new Date(ts * 1000).toISOString().slice(11,16) + " is less than min price and used for heating.");
                    }
                }
                if (!eler.length) {
                    print(_.pId, "No energy prices below min price level. No heating.");
                }
            } else {    // Calculate schedules based on the cheap slots in the heating period.
                var numP = Math.ceil((new Date().getHours() % 23 + 2) / c.tPer);    //finds the current period for forecast calculation    

                // Create an array for each heating period, sort, and push the prices
                var sPPr = c.tPer * sPHr; // slotsPerPeriod -> sPPr
                for (var i = 0; i < _.cPer; i++) {                              //loop through the periods
                    if (c.isFc && (i + 1) != numP) { continue; }                //use only the current period in case of forecast, skip the rest
                    var startSlot = i * sPPr;
                    var endSlot = Math.min((i + 1) * sPPr, pr.length);
                    var oneP = pr.slice(startSlot, endSlot);
                    oneP = srAr(oneP, 1); //sort by price
                    var nSlt = _.hTim * sPHr; // numSlotsToHeat -> nSlt

                    var hHrs = Math.min(oneP.length, nSlt);     //finds max slots to heat in that period

                    for (var a2 = 0; a2 < oneP.length; a2++) {
                        var ts2 = oneP[a2][0];
                        var pric2 = oneP[a2][1];
                        var fee2 = fFee(ts2);
                        if ((a2 < hHrs || pric2 - fee2 < c.lowR) && !(pric2 - fee2 > c.higR)) {
                            eler.push([ts2, pric2]);
                        }
                    }
                }
                if (!eler.length) {
                    print(_.pId, "Current configuration does not permit heating during any slots; it is likely that the AlwaysOffPrice value is set too low.")
                }
            }
            c.pack, pr = null;
            _.manu = false;
            fTmr();     //set default timer
            fdSc(eler); //delete existing schedule and pass eler data to create schedule
            eler = null;
        }

        // Accept partial responses too (e.g., tomorrow not fully published yet). Only require at least 1 row.
        if (raw.length === 0) {
            hErr("Elering API returned 0 price entries.");
            return;
        }
        processRaw(raw);
    });
}

// Get Shelly timezone offset in seconds 
function gTz() {
    const shDt = new Date(Shelly.getComponentStatus("sys").unixtime * 1000);
    const shHr = shDt.getHours();
    const utcH = shDt.toISOString().slice(11, 13);  //UTC hour
    let tz = shHr - utcH;                           //timezone offset
    if (tz > 12) { tz -= 24; }
    if (tz < -12) { tz += 24; }
    return tz * 60 * 60;
}

// Calculate transfer fee based on the timestamp.
function fFee(epoch) {
    const hour = new Date(epoch * 1000).getHours();
    const day = new Date(epoch * 1000).getDay();
    const mnth = new Date(epoch * 1000).getMonth();
    if (_.prov === "Elektlevi") {
        if ((mnth >= 10 || mnth <= 2) && (day === 0 || day === 6) && hour >= 16 && hour < 20) {
            // peak holiday: Nov-Mar, SA-SU at 16:00–20:00
            return c.pack.hMRt;
        } else if ((mnth >= 10 || mnth <= 2) && ((hour >= 9 && hour < 12) || (hour >= 16 && hour < 20))) {
            // peak daytime: Nov-Mar: MO-FR at 09:00–12:00 and at 16:00–20:00
            return c.pack.dMRt;
        } else if (hour < 7 || hour >= 22 || day === 6 || day === 0) {
            //night-time: MO-FR at 22:00–07:00, SA-SU all day
            return c.pack.nRt;
        } else {
            //daytime: MO-FR at 07:00–22:00
            return c.pack.dRt;
        }
    } else if (_.prov === "Imatra") {
        if (gTz() / 60 / 60 === 3) { //summer time
            if (hour < 8 || day === 6 || day === 0) {
                //summer-night-time: MO-FR at 00:00–08:00, SA-SU all day
                return c.pack.nRt;
            } else {
                //daytime: MO-FR at 08:00–24:00
                return c.pack.dRt;
            }
        } else {
            if (hour < 7 || hour >= 23 || day === 6 || day === 0) {
                //winter-night-time: MO-FR at 23:00–07:00, SA-SU all day
                return c.pack.nRt;
            } else {
                //daytime: MO-FR at 07:00–23:00
                return c.pack.dRt;
            }
        }
    } else {
        return 0;
    }
}

// Set countdown timer to flip Shelly status
function fTmr() {
    const timr = _.tmr * 60 + 2; //+2sec to remove flap between continous heating slots
    Shelly.call("Switch.SetConfig", {
        id: c.rId,
        config: {
            auto_on: c.Inv,
            auto_on_delay: timr,
            auto_off: !c.Inv,
            auto_off_delay: timr
        }
    });
}
// Delete the existing schedule if it exists
function fdSc(eler) {
    var idsToDelete = [];
    if (Array.isArray(s.exSc)) {
        idsToDelete = s.exSc.slice(); // copy array
    } else if (s.exSc) {
        idsToDelete = [s.exSc];
    }
    if (idsToDelete.length === 0) {
        wait([fScd, eler]);
        return;
    }
    // delete schedules sequentially to avoid "Too many calls in progress"
    function dSc(list) {
        if (!list || list.length === 0) {
            wait([fScd, eler]);
            return;
        }
        var id = list.splice(0, 1)[0];
        Shelly.call("Schedule.Delete", { id: id }, function (res, err) {
            if (err !== 0) {
                print(_.pId, "Failed to delete schedule", id, ":", err);
            }
            // small delay before next delete to avoid RPC bursts
            Timer.set(200, false, dSc, list);
        });
    }
    dSc(idsToDelete);
}

// Create a new schedule with the advanced timespec to cover all the slots within the same schedule item
function fScd(eler) {
    cntr = 0;
    if (eler === undefined || eler.length == 0) {
        print(_.pId, "No heating calculated for any slots with the current configuration.")
        fKvs();
        return;
    }
    let sArr = srAr(eler, 0);
    eler = [];
    for (let i = 0; i < sArr.length; i++) {
        let ts = sArr[i][0];
        let d = new Date(ts * 1000);
        sArr[i][2] = d.getHours();
        sArr[i][3] = d.getMinutes();
        sArr[i][4] = d.getDate(); // day of month
    }
    let tims = [];
    for (let i = 0; i < sArr.length; i++) {
        tims.push(sArr[i][2] * 100 + sArr[i][3]);
    }
    // create unique list of times (Shelly JS: no Set, no Array.from)
    let uTms = [];
    for (let i = 0; i < tims.length; i++) {
        let v = tims[i];
        let found = false;
        for (let j = 0; j < uTms.length; j++) {
            if (uTms[j] === v) { found = true; break; }
        }
        if (!found) uTms.push(v);
    }
    // simple numeric sort (ascending) - avoid native sort for compatibility
    for (let i = 0; i < uTms.length - 1; i++) {
        for (let j = i + 1; j < uTms.length; j++) {
            if (uTms[i] > uTms[j]) {
                let tmp = uTms[i];
                uTms[i] = uTms[j];
                uTms[j] = tmp;
            }
        }
    }
    tims = null;
    uTms = null;
    // Group unique times by day and minute to reduce number of Schedule.Create calls
    _.scs = [];
    var dMap = {};
    for (var ii = 0; ii < sArr.length; ii++) {
        var ent = sArr[ii];
        var hr = ent[2];
        var min = ent[3];
        var day = ent[4];
        if (!dMap[day]) dMap[day] = {};
        if (!dMap[day][min]) dMap[day][min] = [];
        // add hour if not present
        var alrd = false;
        for (var hh = 0; hh < dMap[day][min].length; hh++) {
            if (dMap[day][min][hh] === hr) { alrd = true; break; }
        }
        if (!alrd) dMap[day][min].push(hr);
    }

    // build schedule list (each entry: {day: number, min: number, hrs: [hours]})
    var sLst = [];
    for (var d in dMap) {
        if (dMap.hasOwnProperty(d)) {
            for (var m in dMap[d]) {
                if (dMap[d].hasOwnProperty(m)) {
                    sLst.push({ day: Number(d), min: Number(m), hrs: dMap[d][m] });
                }
            }
        }
    }
    sArr = null;
    dMap = null;
    print(_.pId, "Heating schedule prepared for", sLst.length, "schedule groups");

    // create schedules sequentially (one Shelly.call at a time) to avoid "Too many calls in progress"
    function cSc(list) {
        if (!list || list.length === 0) {
            wait(fKvs);
            return;
        }
        var it = list.splice(0, 1)[0];
        // sort hours ascending
        for (var i1 = 0; i1 < it.hrs.length - 1; i1++) {
            for (var j1 = i1 + 1; j1 < it.hrs.length; j1++) {
                if (it.hrs[i1] > it.hrs[j1]) { var tmp2 = it.hrs[i1]; it.hrs[i1] = it.hrs[j1]; it.hrs[j1] = tmp2; }
            }
        }
        var hStr = it.hrs.join(",");
        cntr++;
        Shelly.call("Schedule.Create", {
            enable: true,
            timespec: "0 " + it.min + " " + hStr + " " + it.day + " * *",
            calls: [{ method: "Switch.Set", params: { id: c.rId, on: !c.Inv } }]
        }, function (res, err, msg) {
            if (err !== 0) {
                print(_.pId, "Scheduler not created:", err, msg);
            } else {
                _.scs.push(res.id);
            }
            cntr--;
            // small delay before next ON schedule create to avoid RPC bursts
            Timer.set(500, false, cSc, list);
        });
    }

    cSc(sLst);
}

// Store the schedulerID, version and last calculation to KVS to have them in case of power outage
function fKvs() {
    // Atomic KVS write with retries to avoid orphan schedules on partial failures
    cntr = 1;
    s.last = new Date().toString();
    s.exSc = _.scs; // write only after schedule creation succeeded
    s.vers = _.newV;

    var maxRetries = 3;
    var attempt = 0;

    function doWrite() {
        attempt++;
        var payload = JSON.stringify(kvsS());
        Shelly.call("KVS.set", { key: "SmartHeatingSys" + _.sId, value: payload }, function (res, err) {
            if (err === 0) {
                cntr--;
                s.last = null;
                print(_.pId, "Script v", _.newV, (_.scs.length > 0 ? " created " + _.scs.length + " schedules" : "") + ", next heating calculation at", nxHr(1) + (_.updD < 10 ? ":0" : ":") + _.updD);
                wait(f_Wd);
            } else {
                if (attempt < maxRetries) {
                    // exponential backoff (500ms, 1000ms, 2000ms)
                    var backoff = 500 * Math.pow(2, attempt - 1);
                    print(_.pId, "KVS.set failed (attempt", attempt, "), retrying in", backoff, "ms");
                    Timer.set(backoff, false, doWrite);
                } else {
                    // final failure: log and proceed to start watchdog to avoid orphan schedules
                    cntr--;
                    print(_.pId, "KVS.set failed after", attempt, "attempts. Schedules may be orphaned. Payload:", payload);
                    s.last = null;
                    wait(f_Wd);
                }
            }
        });
    }

    doWrite();
}

//if the internet is not working or Elering is down
function fMan() {
    if (_.manu) {
        return;
    }
    _.manu = true;

    let chpH = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 22, 23, 18, 19, 20];
    let eler = [];
    for (let i = 0; i < _.cPer; i++) {                  //create schedule for each period
        let hT = (i * c.tPer) + _.hTim;                 //find the end of the period
        hT = hT > 24 ? 24 : hT;                         //if the end of the period is more than 24, set it to 24
        for (let j = i * c.tPer; j < hT; j++) {         //find the prices in each period
            eler.push([chpH[j], "-"]);                  //copy the price to the new array
        }
    }
    chpH = null;
    fTmr();     //set default timer
    fdSc(eler); //delete existing schedule and pass schedule data to create schedule
}

// Shelly doesnt support Javascript sort; use an in-place selection sort without splice (no extra allocations)
function srAr(arr, sort) {
    var n = arr.length;
    for (var i = 0; i < n - 1; i++) {
        var minIdx = i;
        var minVal = arr[i][sort];
        for (var j = i + 1; j < n; j++) {
            var v = arr[j][sort];
            if (v < minVal) { minVal = v; minIdx = j; }
        }
        if (minIdx !== i) {
            var tmp = arr[i];
            arr[i] = arr[minIdx];
            arr[minIdx] = tmp;
        }
    }
    return arr;
}

// Handle errors by logging and retrying or setting manual mode.
function hErr(msg) {
    _.rtry++;
    if (_.rtry < 3) {
        print(_.pId, "# Internet error, retrying in 5 min (attempt", _.rtry, "): ", msg);
        Timer.set(300000, false, function() { strt(); }); // retry after 5 min
    } else {
        print(_.pId, "# Internet error after", _.rtry, "attempts, using historical cheap hours because ", msg);
        fMan();     //set schedule manually
    }
    _.isLp = false;
}
// Wait for the RPC calls to be completed before starting next function.
function wait(data) {
    if (cntr !== 0) {
        Timer.set(1000, false, wait, data);
        return;
    }
    if (typeof data === "function") {   //if data is a function, call it
        data();
    } else {                            //if data is an array, the first element is a function and the second element is a parameter
        data[0](data[1]);
    }
}

// Next hour for heating calculation
function nxHr(adHr) {
    const chkT = c.isFc && c.tPer > 0 ? c.tPer : 24;
    if (chkT === 24) {
        return 21;  // run at 21:47 to prepare for 22:00 schedule
    } else {
        const hr = (Math.ceil((new Date(Date.now() + (adHr * 60 * 60 * 1000)).getHours() + 1) / chkT) * chkT) - 1;
        return hr > 23 ? 23 : hr;
    }
}

/**
Getting prices or forecast for today if 
    * prices or forecast have never been fetched OR 
    * prices or forecast are not from today or yesterday OR 
    * prices or forecast needs regular update
 */
function updt(ts) {
    const nHr = nxHr(0);                                //next hour for heating calculation
    const now = new Date();                             //now
    const yDt = new Date(now - 60 * 60 * 24 * 1000);    //yesterday
    const tDt = new Date(ts * 1000);                    //timestamp
    const tTd = tDt.getFullYear() === now.getFullYear() && tDt.getMonth() === now.getMonth() && tDt.getDate() === now.getDate();
    const tYd = tDt.getFullYear() === yDt.getFullYear() && tDt.getMonth() === yDt.getMonth() && tDt.getDate() === yDt.getDate();
    const tAft = tDt.getHours() === nHr && tDt.getMinutes() >= 45 && tTd;  // check if already run today at 21:45+
    const isTm = now.getHours() === nHr && now.getMinutes() >= 45;  // trigger at 21:45+
    return (isTm && !tAft) || !(tTd || tYd);
}

// This loop is to update the heating schedule
function loop() {
    if (_.isLp) {
        return;
    }
    _.isLp = true;
    if (updt(_.tsPr) || c.isFc && updt(_.tsFc)) {   //check if the prices or forecast needs to be updated
        strt();                                     //start the program
    } else {
        _.isLp = false;
    }
}

let isTm = false;   //check if Shelly has time
let t_hd;           //timer handle
let t_ct = 0;       //time counter
let lNot = true;    //loop notification
function fcTm() {
    const epch = Shelly.getComponentStatus("sys").unixtime;
    if (epch > 0) {
        //if time is OK, then stop the timer
        Timer.clear(t_hd);
        isTm = true;
        print(_.pId, "Shelly has time ", new Date(epch * 1000));
        //start the main loop with a random delay (0-5 sec) to avoid the same starting time for concurrent instances
        Timer.set(Math.floor(Math.random() * 5) * 1000, false, loop);
    } else {
        t_ct++;
        print(_.pId, "Shelly has no time", t_ct, "seconds. We wait for the time to be set.");
        if (t_ct > 30 && lNot) {
            loop(); //start the main loop if the time is not set in 30 seconds
            lNot = false;
        }
        return;
    }
}

/*  ---------  WATCHDOG START  ---------   */
/** find watchdog script ID */
function f_Wd() {
    Shelly.call('Script.List', null, function (res) {
        if (res) {
            let id = 0;
            const scr = res.scripts;
            res = null;
            for (let i = 0; i < scr.length; i++) {
                if (scr[i].name === "watchdog") {
                    id = scr[i].id;
                    break;
                }
            }
            /** Create a new script (id==0) or stop the existing script (id<>0) if watchdog found. */
            if (id === 0) {
                Shelly.call('Script.Create', { name: "watchdog" }, putC, { id: id });   //create a new watchdog 
            } else {
                Shelly.call('Script.Stop', { id: id }, putC, { id: id });               //stop the existing watchdog 
            }
        }
    });
}

// Add code to the watchdog
function putC(res, err, msg, data) {
    if (err !== 0) {
        print(_.pId, "Watchdog script not created:", msg, ". Schedule will not be deleted if heating script is stopped or deleted.");
    } else {
          /* Use a compact, ES5-compatible watchdog script to avoid runtime parser issues on some Shelly devices.
              Build the code as an array of short lines and join them to avoid extremely long single-line literals
              and to avoid arrow functions which older Shelly runtimes may not support. */
          var wc = [];
          wc.push("var scId = 0;");
          wc.push("function strt(){ Shelly.call('KVS.Get', { key: 'SmartHeatingSys' + scId }, function(res){ if (res && typeof res.value === 'string') { try { delS(JSON.parse(res.value)); } catch (e) { print('Watchdog: invalid KVS data'); } } }); }");
          wc.push("function delS(e){");
          wc.push("  if (Array.isArray(e.ExistingSchedule)){");
          wc.push("    for (var i = 0; i < e.ExistingSchedule.length; i++){");
          wc.push("      (function(id){ Shelly.call('Schedule.Delete', { id: id }, function(res, err){ if (err !== 0) print('Script #' + scId, 'schedule ', id, ' deletion by watchdog failed.'); else print('Script #' + scId, 'schedule ', id, ' deleted by watchdog.'); }, { id: id }); })(e.ExistingSchedule[i]);");
          wc.push("    }");
          wc.push("  } else if (e.ExistingSchedule){");
          wc.push("    Shelly.call('Schedule.Delete', { id: e.ExistingSchedule }, function(res, err){ if (err !== 0) print('Script #' + scId, 'schedule ', e.ExistingSchedule, ' deletion by watchdog failed.'); else print('Script #' + scId, 'schedule ', e.ExistingSchedule, ' deleted by watchdog.'); }, { id: e.ExistingSchedule });");
          wc.push("  }");
          wc.push("  updK(e);");
          wc.push("}");
          wc.push("function updK(e){ e.ExistingSchedule = []; Shelly.call('KVS.set', { key: 'SmartHeatingSys' + scId, value: JSON.stringify(e) }); }");
          wc.push("Shelly.addStatusHandler(function(st){ if (st && st.name === 'script' && st.delta && !st.delta.running){ scId = st.id; strt(); } });");
          var code = wc.join('\n');
        const id = res.id > 0 ? res.id : data.id;   //get the script ID
        Shelly.call('Script.PutCode', { id: id, code: code }, function (res, err, msg, data) {
            if (err === 0) {
                a_St(data.id);
            } else {
                print(_.pId, "Code is not added to the script:", msg, ". Schedule will notbe deleted if heating script is stopped or deleted.")
            }
        }, { id: id });
    }
}

// Enable autostart for the watchdog
function a_St(sId) {
    if (!Shelly.getComponentConfig("script", sId).enable) {
        Shelly.call('Script.SetConfig', { id: sId, config: { enable: true } }, function (res, err, msg) {
            if (err !== 0) {
                print(_.pId, "Watchdog script autostart is not enabled.", msg, ". After Shelly restart, this script will not start and schedule is not deleted if heating script is stopped or deleted.");
            }
        });
    }
    // Start the watchdog
    Shelly.call('Script.Start', { id: sId }, function (res, err, msg) {
        if (err === 0) {
            print(_.pId, "Watchdog script created and started successfully.");
            print("// Memory Used:", Shelly.getComponentStatus("script", Shelly.getCurrentScriptId()).mem_used,
                "Peak:", Shelly.getComponentStatus("script", Shelly.getCurrentScriptId()).mem_peak);

        } else {
            print(_.pId, "Watchdog script is not started.", msg, ". Schedule will not be deleted if heating script is stopped or deleted.");
        }
    });
    _.isLp = false;
}
/*  ---------  WATCHDOG END  ---------   */

t_hd = Timer.set(1000, true, fcTm);     //start the Shelly timecheck timer
Timer.set(_.freq * 1000, true, loop);   //start the main loop with a frequency of 5 minutes