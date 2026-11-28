/*
Smart Heating Management with Shelly - Supernova Edition
Memory-optimized version for Shelly Gen2 devices
CSV-based data fetching with 6-hour time windows
22:00-22:00 optimization period with 4 sequential requests
All variables/functions <= 4 characters
Shelly-compatible JavaScript only - see https://shelly-api-docs.shelly.cloud/gen2/Scripts/ShellyScriptLanguageFeatures/
*/

let c = {
    tPer: 24,       // Time period (h)
    hTim: 2,        // Heating time (h/period)
    isFc: false,    // Use forecast
    pack: "VORK5",  // Energy provider
    lowR: -100,     // Min price (EUR/MWh)
    higR: 300,      // Max price (EUR/MWh)
    Inv: false,     // Inverted relay
    rId: 0,         // Relay ID
    cnty: "ee",     // Country code
    hCur: 0,        // Heating curve
    tmr: 15,        // Default timer
    pFac: 0.5,      // Power factor
    mnKv: true,     // Force KVS mode
    dbgT: true,    // Debug with todays data
}

let s = {
    last: 0,        // Last calculation
    exSc: 0,        // Existing schedule
    vers: 0,        // Version
}

let _ = {
    hTim: 0,        // Heating time
    cPer: 0,        // Number of periods
    tsPr: '',       // Price timestamp
    tsFc: '',       // Forecast timestamp
    freq: 300,      // Script frequency (s)
    isLp: false,    // Loop flag
    updD: 45,       // Update delay (min)
    sId: Shelly.getCurrentScriptId(),
    pId: "Id" + Shelly.getCurrentScriptId() + ": ",
    scId: '',       // Schedule ID
    manu: false,    // Manual heating flag
    prov: "None",   // Provider name
    newV: 4.7,      // New version
    sdOk: false,    // System data OK
    cdOk: false,    // Config data OK
    dbTm: true,     // Debug tomorrow
    rtry: 0,        // Retry counter
}

let cntr = 0;    // Counter for async functions
let isTm = false; // Shelly time check
let t_hd;        // Timer handle
let t_ct = 0;    // Time counter
let lNot = true; // Loop notification

// Memory management constants (OPTIMIZED)
const MAX_MEM = 1800;        // Actual available memory
const CHUNK_SZ = 4;          // Process 4 slots at once (1 hour)
const MAX_PER = 4;           // Max periods
const MAX_SLT = 2;           // Max 2 slots per period
const CLEAN_IV = 4;          // Cleanup every 4 slots

// Pre-allocated period buffers (fixed size)
let pBuf = [];
for (let p = 0; p < MAX_PER; p++) {
    pBuf[p] = {
        slots: [],
        count: 0
    };
}

// Debug: Log buffer initialization
print("Id" + Shelly.getCurrentScriptId() + ": ", "Initialized", MAX_PER, "period buffers");

// Schedule storage (object-based, no Map)
let schSt = {};

// Temporary processing arrays
let tmpA = [];
let resA = [];

// Memory monitoring
function getMem() {
    let mem = Shelly.getComponentStatus("script", _.sId);
    return {
        used: mem.mem_used,
        peak: mem.mem_peak,
        pct: (mem.mem_used / MAX_MEM) * 100
    };
}

function chkMem() {
    let usage = getMem();
    if (usage.used > 1500) {  // More reasonable: cleanup at 1500 bytes
        print(_.pId, "High mem usage:", usage.used, "bytes");
        forceClean();
    }
}

function forceClean() {
    // Clear temporary arrays
    if (tmpA) tmpA.length = 0;
    if (resA) resA.length = 0;

    // Clear period buffers completely
    for (let p = 0; p < MAX_PER; p++) {
        pBuf[p].slots.length = 0;
        pBuf[p].count = 0;
        // Force array recreation for minimal memory
        pBuf[p].slots = [];
    }

    // Clear schedule storage if it exists
    if (schSt) {
        for (let key in schSt) {
            delete schSt[key];
        }
    }

    // Force GC multiple times if available (check if gc exists)
    if (typeof gc !== 'undefined') {
        gc();
        gc();
    }
}

function strt() {
    sAut();
    gKvs();
}

function sAut() {
    if (!Shelly.getComponentConfig("script", _.sId).enable) {
        Shelly.call('Script.SetConfig', { id: _.sId, config: { enable: true } },
            function (res, err, msg) {
                if (err != 0) {
                    print(_.pId, "Autostart not enabled.", msg);
                }
            });
    }
}

function memC(dt) {
    c.tPer = (typeof dt.tper === 'number' && dt.tper >= 0 && dt.tper <= 24) ? dt.tper : 24;
    c.hTim = (typeof dt.htim === 'number' && dt.htim >= 0 && dt.htim <= 24) ? dt.htim : 10;
    c.isFc = dt.fcst === 1;
    c.pack = (typeof dt.pack === 'string' && dt.pack) ? dt.pack : "VORK2";
    c.lowR = (typeof dt.lowp === 'number') ? dt.lowp : 1;
    c.higR = (typeof dt.higp === 'number') ? dt.higp : 300;
    c.Inv = dt.invr === 1;
    c.rId = (typeof dt.rlay === 'number') ? dt.rlay : 0;
    c.cnty = (typeof dt.cntr === 'string' && dt.cntr) ? dt.cntr : "ee";
    c.hCur = (typeof dt.hcur === 'number') ? dt.hcur : 0;
    c.mnKv = dt.mkvs === 1;
    c.dbgT = dt.dbgt === 1;
    return c;
}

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

function memS(dt) {
    var ex = dt.ExistingSchedule;
    if (ex === null || ex === undefined) {
        s.exSc = [];
    } else if (Array.isArray(ex)) {
        s.exSc = ex;
    } else if (typeof ex === 'number') {
        s.exSc = [ex];
    } else if (typeof ex === 'string') {
        try {
            var parsed = JSON.parse(ex);
            if (Array.isArray(parsed)) s.exSc = parsed;
            else if (typeof parsed === 'number') s.exSc = [parsed];
            else s.exSc = [];
        } catch (e) {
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

function kvsS() {
    let sdat = {};
    sdat.LastCalculation = s.last;
    sdat.ExistingSchedule = s.exSc;
    sdat.Version = s.vers;
    return sdat;
}

function gKvs() {
    cntr = 2;
    Shelly.call('KVS.Get', { key: "SmartHeatingConf" + _.sId },
        function (res, err) {
            cntr--;
            if (err !== 0) {
                return;
            }
            c = memC(JSON.parse(res.value));
            _.cdOk = true;
        });

    Shelly.call('KVS.Get', { key: "SmartHeatingSys" + _.sId },
        function (res, err) {
            cntr--;
            if (err !== 0) {
                return;
            }
            s = memS(JSON.parse(res.value));
            _.sdOk = true;
        });
    wait(inst);
}

function inst() {
    print(_.pId, "Using KVS mode");
    tKvs();
}

function tKvs() {
    Shelly.call("KVS.set", { key: "SmartHeatingConf" + _.sId, value: JSON.stringify(kvsC()) },
        function (res, err, msg) {
            if (err !== 0) {
                print(_.pId, "Config not stored:", err, msg);
            } else {
                print(_.pId, "Config stored in KVS");
            }
        });
    main();
}

function main() {
    _.rtry = 0;
    _.cPer = c.tPer <= 0 ? 0 : Math.ceil(24 / c.tPer);
    _.hTim = c.hTim > c.tPer ? c.tPer : c.hTim;

    if (!isTm) {
        hErr("No time");
        return;
    }

    if (c.pack.substring(0, 4) == "VORK") {
        _.prov = "Elektlevi";
    } else if (c.pack.substring(0, 4) == "PART") {
        _.prov = "Imatra";
    }
    print(_.pId, "Provider:", _.prov, c.pack);

    if (c.isFc && c.tPer > 0) {
        gFcs();
    } else {
        gEle();
    }
}

function gFcs() {
    let lat = JSON.stringify(Shelly.getComponentConfig("sys").location.lat);
    let lon = JSON.stringify(Shelly.getComponentConfig("sys").location.lon);
    let url = "https://api.open-meteo.com/v1/forecast?hourly=apparent_temperature&timezone=auto&forecast_days=1&forecast_hours=";
    url = url + c.tPer + "&latitude=" + lat + "&longitude=" + lon;
    print(_.pId, "Forecast URL:", url);
    Shelly.call("HTTP.GET", { url: url, timeout: 5, ssl_ca: "*" }, function (res, err) {
        url = null;
        if (err != 0 || res === null || res.code != 200) {
            hErr("Forecast HTTP error");
            return;
        }

        let temp = JSON.parse(res.body)["hourly"]["apparent_temperature"];
        res = null;
        let sumT = 0;
        for (let i = 0; i < temp.length; i++) {
            sumT += temp[i];
        }

        let tFcs = Math.ceil(sumT / c.tPer);
        _.tsFc = Math.floor(Date.now() / 1000.0);

        let maxT = 16;
        let fcTm = ((maxT - tFcs) * (c.pFac - 1) + (maxT - tFcs + c.hCur * 2 - 2));
        fcTm = fcTm < 0 || tFcs > maxT ? 0 : fcTm;
        _.hTim = Math.floor(fcTm / _.cPer);
        _.hTim = _.hTim > c.tPer ? c.tPer : _.hTim;
        _.hTim = _.hTim < c.hTim ? c.hTim : _.hTim;

        print(_.pId, "Forecast temp:", tFcs, "°C, heating:", _.hTim, "hours");
        gEle();
    });
}

// Parse CSV data - simplified for current Elering format
function parseCSVOld(body) {
    // Reduced logging to prevent memory pressure
    let raw = [];
    let lines = body.split("\n");

    // Skip header line
    for (let i = 1; i < lines.length; i++) {
        let line = lines[i].trim();
        if (!line) continue;

        // Split CSV line by semicolon
        let parts = line.split(";");

        if (parts.length >= 3) {
            // Extract UTC timestamp (remove quotes)
            let utcTsStr = parts[0];
            let utcTs = Number(utcTsStr.substring(1, utcTsStr.length - 1));

            // Extract price (remove quotes and convert European decimal)
            let priceStr = parts[2];
            priceStr = priceStr.substring(1, priceStr.length - 1);
            let price = Number(priceStr.replace(",", "."));

            if (!isNaN(utcTs) && !isNaN(price)) {
                // Add transfer fee
                price += fFee(utcTs);
                raw.push([utcTs, Math.round(price * 100) / 100]);
            }
        }
    }

    // Check if we got enough data (at least 12 entries for 12-hour window)
    if (raw.length < 12) {
        print(_.pId, "CSV parsing error: got only", raw.length, "entries");
        return [];
    }

    return raw;
}

// CSV-only implementation (no fallback) - 12h windows for Shelly compatibility

// Time-windowed fetching for 22:00-22:00 optimization period
function gEle() {
    // Calculate 22:00-22:00 optimization window using Estonian local time (UTC+3 in October DST)
    var epch = Shelly.getComponentStatus("sys").unixtime;
    var lEpch = epch + 3 * 3600; // Estonian timezone is UTC+3 in October (DST)
    var lNow = new Date(lEpch * 1000);

    // Calculate local midnight (start of current day in Estonian local time)
    var lYear = lNow.getFullYear();
    var lMonth = lNow.getMonth();
    var lDate = lNow.getDate();
    var lME = new Date(lYear, lMonth, lDate).getTime() / 1000; // Local midnight in UTC seconds

    // Determine optimization window based on debug mode
    var sLE, eLE;
    if (c.dbgT) {
        // Debug mode: Use yesterday's data to test today's optimization window
        // Yesterday 22:00 to Today 22:00 (using available historical data)
        sLE = lME - 24 * 3600 + 22 * 3600;  // Yesterday 22:00 local
        eLE = sLE + 24 * 3600;              // Today 22:00 local
        print(_.pId, "Debug mode: yesterday 22:00 to today 22:00 (using available data)");
    } else {
        // Production mode: Optimize for today 22:00 to tomorrow 22:00
        // Run script at 21:46 daily when full next-day pricing is available
        sLE = lME + 22 * 3600;              // Today 22:00 local
        eLE = sLE + 24 * 3600;              // Tomorrow 22:00 local
        print(_.pId, "Production mode: today 22:00 to tomorrow 22:00");
    }

    // ADJUST OPTIMIZATION WINDOW: Extend start time by 4 hours to include early data
    // This accounts for API returning data slightly before the requested window
    sLE = sLE - 4 * 3600;  // Start 4 hours earlier
    print(_.pId, "Adjusted optimization window start by -4 hours for data alignment");

    // Convert local timestamps back to UTC for API calls
    optSLE = sLE - 3 * 3600; // Store UTC versions globally
    optELE = eLE - 3 * 3600;

    print(_.pId, "Optimization window (Estonian local):", new Date(sLE * 1000), "to", new Date(eLE * 1000));
    print(_.pId, "Optimization window (UTC):", new Date(optSLE * 1000), "to", new Date(optELE * 1000));
    print(_.pId, "Current Estonian local time:", lNow);

    // Fetch data in 12-hour windows (2 calls total) to work within Shelly limits
    fetchTimeWindow12h(optSLE, optELE, 0);
}

function fetchTimeWindow12h(sLE, eLE, windowIndex) {
    var windowSize = 12 * 3600; // 12 hours in seconds
    var totalWindows = 2; // 24 hours / 12 hours

    if (windowIndex >= totalWindows) {
        // All windows processed, finalize
        finalizeSchedule();
        return;
    }

    var wStart = sLE + (windowIndex * windowSize);
    var wEnd = Math.min(wStart + windowSize, eLE);

    var sUE = wStart - gTz();
    var eUE = wEnd - gTz();

    var dSt = new Date(sUE * 1000).toISOString().slice(0, 16) + "Z";
    var dEn = new Date(eUE * 1000).toISOString().slice(0, 16) + "Z";
    // Try CSV endpoint for smaller data size
    var url = "https://dashboard.elering.ee/api/nps/price/csv?fields=" + c.cnty + "&start=" + dSt + "&end=" + dEn;

    print(_.pId, "Window", windowIndex + 1, "/", totalWindows, "12h CSV URL:", url);
    print(_.pId, "About to call Shelly.call HTTP.GET for window", windowIndex + 1, "- RELIABILITY MODE");

    Shelly.call("HTTP.GET", { url: url, timeout: 10, ssl_ca: "*" }, function (res, err) {
        // Reduced logging to prevent memory pressure
        if (err != 0 || res === null || res.code != 200 || !res.body_b64) {
            print(_.pId, "Window", windowIndex + 1, "HTTP error:", err, "code:", res ? res.code : "no response");
            hErr("CSV HTTP error for window " + windowIndex);
            return;
        }

        // Decode base64 CSV data (like oldcsv.js)
        let decodedBody = atob(res.body_b64);
        let body = decodedBody.substring(decodedBody.indexOf("\n") + 1); // Skip header
        res = null;

        // Parse CSV data using oldcsv.js method
        var data = parseCSVOld(body);
        print(_.pId, "Window", windowIndex + 1, "parsed", data.length, "entries");

        // Process this window's data
        procWindow(data, function() {
            print(_.pId, "Window", windowIndex + 1, "complete");

            // CRITICAL: Clean up memory between windows
            data = null;
            forceClean();

            // Fetch next window - SEQUENTIAL with LONGER delay for RELIABILITY
            Timer.set(2000, false, function() {  // 2 second delay for stability
                fetchTimeWindow12h(sLE, eLE, windowIndex + 1);
            });
        });
    });
}

function procWindow(data, callback) {
    if (!data || data.length === 0) {
        callback();
        return;
    }

    // Process in very small chunks for memory safety
    print(_.pId, "About to call procChunk with data length:", data.length);
    procChunk(data, 0, callback);
}

function finalizeSchedule() {
    print(_.pId, "All windows processed, finalizing schedule...");

    // Calculate slot length from collected data
    var sL = 60;
    if (c.tPer > 0 && pBuf[0].slots.length > 1) {
        sL = (pBuf[0].slots[1][0] - pBuf[0].slots[0][0]) / 60;
    }
    _.tmr = sL;

    print(_.pId, "Slot length:", sL, "min");
    print(_.pId, "Total slots collected:", resA ? resA.length : 0);

    // Debug: Check period buffers
    for (var p = 0; p < MAX_PER; p++) {
        print(_.pId, "Period", p, "buffer slots:", pBuf[p].slots.length);
    }

    c.pack = null;
    _.manu = false;
    fTmr();
    fdSc(resA);
    resA = null;

    // CRITICAL FIX: Move watchdog initialization to END of ALL processing
    // This prevents RPC call conflicts that block HTTP callbacks
    Timer.set(2000, false, f_Wd);  // Delay to ensure all processing complete
}

// Process data in chunks (single request, chunked processing)
function procChunk(data, start, callback) {
    if (start >= data.length) {
        callback();
        return;
    }

    var end = Math.min(start + CHUNK_SZ, data.length);
    var chunk = data.slice(start, end);

    // Reduced logging to prevent memory pressure
    if (start === 0) {
        print(_.pId, "Processing", data.length, "items in chunks of", CHUNK_SZ);
    }

    // Filter and sort chunk - only process data within optimization window
    var filtSlots = [];
    for (var i = 0; i < chunk.length; i++) {
        var item = chunk[i];
        var ts = item[0];  // timestamp is first element

        // Skip data outside optimization window (22:00-22:00)
        // For debug mode, allow all data since we're testing with historical data
        // DISABLE FILTERING FOR NOW TO SEE ALL DATA
        // if (!c.dbgT && (ts < optSLE || ts >= optELE)) {
        //     continue;  // Skip this timestamp
        // }

        var pric = item[1] + fFee(ts);  // price is second element

        if (c.tPer <= 0) {
            // Min-max mode
            if (pric < c.lowR) {
                filtSlots.push([ts, pric]);
            }
        } else {
            // Period mode - add to appropriate period
            addToPer(ts, pric);
        }
    }

    // Sort filtered slots using Shelly-compatible method
    filtSlots = srtA(filtSlots, 1);

    // Keep only top slots per period
    for (var p = 0; p < MAX_PER; p++) {
        if (pBuf[p].slots.length > MAX_SLT) {
            pBuf[p].slots = pBuf[p].slots.slice(0, MAX_SLT);
        }
    }

    // Cleanup after every chunk
    if ((start / CHUNK_SZ) % CLEAN_IV === 0) {
        chkMem();
    }

    // Process next chunk with reasonable delay
    Timer.set(50, false, function() {  // Reduced delay for better performance
        procChunk(data, end, callback);
    });
}

// Global optimization window start/end times (calculated once in gEle)
let optSLE = 0;  // Optimization window start (22:00 local)
let optELE = 0;  // Optimization window end (22:00 local next day)


// Add slot to appropriate period buffer
function addToPer(ts, pric) {
    if (c.tPer <= 0) return;

    // Use the global optimization window calculated in gEle()
    var sLE = optSLE;
    var eLE = optELE;

    // Calculate period duration and index
    var pDr = c.tPer > 0 ? (eLE - sLE) / _.cPer : 0;
    var pI = Math.floor((ts - sLE) / pDr);

    if (isNaN(pI) || pI < 0 || pI >= _.cPer) {
        print(_.pId, "Invalid period index:", pI, "for timestamp:", ts, "sLE:", sLE, "eLE:", eLE, "pDr:", pDr, "cPer:", _.cPer);
        return;
    }

    var buf = pBuf[pI];
    if (!buf) {
        print(_.pId, "Error: Period buffer", pI, "is undefined");
        return;
    }

    if (buf.count < MAX_SLT) {
        buf.slots.push([ts, pric]);
        buf.count++;
        srtA(buf.slots, 1);
    } else if (pric < buf.slots[MAX_SLT-1][1]) {
        buf.slots[MAX_SLT-1] = [ts, pric];
        srtA(buf.slots, 1);
    }
}

// Generate final schedule from period buffers
function genSch() {
    resA = [];

    if (c.tPer <= 0) {
        // Min-max mode: use all collected slots
        for (var p = 0; p < MAX_PER; p++) {
            for (var s = 0; s < pBuf[p].slots.length; s++) {
                var slot = pBuf[p].slots[s];
                if (slot[1] < c.lowR) {
                    resA.push(slot);
                }
            }
        }
    } else {
        // Period mode: use top slots from each period
        var sPH = 60 / _.tmr;
        var nP = Math.ceil((new Date().getHours() % 23 + 2) / c.tPer);

        for (var i = 0; i < _.cPer; i++) {
            if (c.isFc && (i + 1) != nP) continue;

            var buf = pBuf[i];
            var nSl = _.hTim * sPH;
            var hHr = Math.min(buf.slots.length, nSl);

            for (var a = 0; a < buf.slots.length; a++) {
                var ts = buf.slots[a][0];
                var pric = buf.slots[a][1];
                if ((a < hHr || pric < c.lowR) && !(pric > c.higR)) {
                    resA.push([ts, pric]);
                }
            }
        }
    }

    print(_.pId, "Generated", resA.length, "schedule slots");
}

function gTz() {
    let shDt = new Date(Shelly.getComponentStatus("sys").unixtime * 1000);
    let shHr = shDt.getHours();
    let utcH = shDt.toISOString().slice(11, 13);
    let tz = shHr - utcH;
    if (tz > 12) { tz -= 24; }
    if (tz < -12) { tz += 24; }
    return tz * 60 * 60;
}

function fFee(epoch) {
    let hour = new Date(epoch * 1000).getHours();
    let day = new Date(epoch * 1000).getDay();
    let mnth = new Date(epoch * 1000).getMonth();

    if (_.prov === "Elektlevi") {
        if ((mnth >= 10 || mnth <= 2) && (day === 0 || day === 6) && hour >= 16 && hour < 20) {
            return c.pack.hMRt;
        } else if ((mnth >= 10 || mnth <= 2) && ((hour >= 9 && hour < 12) || (hour >= 16 && hour < 20))) {
            return c.pack.dMRt;
        } else if (hour < 7 || hour >= 22 || day === 6 || day === 0) {
            return c.pack.nRt;
        } else {
            return c.pack.dRt;
        }
    } else if (_.prov === "Imatra") {
        if (gTz() / 60 / 60 === 3) {
            if (hour < 8 || day === 6 || day === 0) {
                return c.pack.nRt;
            } else {
                return c.pack.dRt;
            }
        } else {
            if (hour < 7 || hour >= 23 || day === 6 || day === 0) {
                return c.pack.nRt;
            } else {
                return c.pack.dRt;
            }
        }
    } else {
        return 0;
    }
}

function fTmr() {
    let timr = _.tmr * 60 + 2;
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

function fdSc(eler) {
    var idsToDelete = [];
    if (Array.isArray(s.exSc)) {
        idsToDelete = s.exSc.slice();
    } else if (s.exSc) {
        idsToDelete = [s.exSc];
    }

    if (idsToDelete.length === 0) {
        wait([fScd, eler]);
        return;
    }

    function dSc(list) {
        if (!list || list.length === 0) {
            wait([fScd, eler]);
            return;
        }
        var id = list.splice(0, 1)[0];
        Shelly.call("Schedule.Delete", { id: id }, function (res, err) {
            if (err !== 0) {
                print(_.pId, "Failed to delete schedule", id);
            }
            Timer.set(200, false, dSc, list);
        });
    }
    dSc(idsToDelete);
}

function fScd(eler) {
    cntr = 0;
    if (eler === undefined || (eler && eler.length == 0)) {
        print(_.pId, "No heating slots calculated");
        _.scs = [];  // Initialize empty schedule array
        fKvs();
        return;
    }

    // Generate schedule from processed data
    genSch();

    let sArr = resA ? resA.slice() : [];
    resA = [];

    for (let i = 0; i < sArr.length; i++) {
        let ts = sArr[i][0];
        let d = new Date(ts * 1000);
        sArr[i][2] = d.getHours();
        sArr[i][3] = d.getMinutes();
        sArr[i][4] = d.getDate();
    }

    let tims = [];
    for (let i = 0; i < sArr.length; i++) {
        tims.push(sArr[i][2] * 100 + sArr[i][3]);
    }

    // Find unique times
    let uTms = [];
    for (let i = 0; i < tims.length; i++) {
        let v = tims[i];
        let found = false;
        for (let j = 0; j < uTms.length; j++) {
            if (uTms[j] === v) { found = true; break; }
        }
        if (!found) uTms.push(v);
    }

    // Sort unique times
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

    // Group by day and minute
    _.scs = [];
    var dMap = {};
    for (var ii = 0; ii < sArr.length; ii++) {
        var ent = sArr[ii];
        var hr = ent[2];
        var min = ent[3];
        var day = ent[4];
        if (!dMap[day]) dMap[day] = {};
        if (!dMap[day][min]) dMap[day][min] = [];
        var alrd = false;
        for (var hh = 0; hh < dMap[day][min].length; hh++) {
            if (dMap[day][min][hh] === hr) { alrd = true; break; }
        }
        if (!alrd) dMap[day][min].push(hr);
    }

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
    print(_.pId, "Schedule groups:", sLst.length);

    function cSc(list) {
        if (!list || list.length === 0) {
            wait(fKvs);
            return;
        }
        var it = list.splice(0, 1)[0];

        // Sort hours
        for (var i1 = 0; i1 < it.hrs.length - 1; i1++) {
            for (var j1 = i1 + 1; j1 < it.hrs.length; j1++) {
                if (it.hrs[i1] > it.hrs[j1]) {
                    var tmp2 = it.hrs[i1];
                    it.hrs[i1] = it.hrs[j1];
                    it.hrs[j1] = tmp2;
                }
            }
        }

        var hStr = it.hrs.join(",");
        cntr++;
        // Create weekday-specific schedule to avoid conflicts
        // Today (weekday X) 22:00 - Tomorrow (weekday X+1) 22:00
        var todayWeekday = new Date().getDay();
        var tomorrowWeekday = (todayWeekday + 1) % 7;

        Shelly.call("Schedule.Create", {
            enable: true,
            timespec: "0 " + it.min + " " + hStr + " " + it.day + " * *",
            calls: [{ method: "Switch.Set", params: { id: c.rId, on: !c.Inv } }]
        }, function (res, err, msg) {
            if (err !== 0) {
                print(_.pId, "Schedule not created:", err, msg);
            } else {
                _.scs.push(res.id);
            }
            cntr--;
            Timer.set(500, false, cSc, list);
        });
    }

    cSc(sLst);
}

function fKvs() {
    cntr = 1;
    s.last = new Date().toString();
    s.exSc = _.scs;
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
                print(_.pId, "Script v", _.newV, "created", _.scs.length, "schedules");
                // CRITICAL FIX: Watchdog now initialized from finalizeSchedule()
                // This prevents RPC conflicts during HTTP processing
                _.isLp = false;  // Allow main loop to continue
            } else {
                if (attempt < maxRetries) {
                    var backoff = 500 * Math.pow(2, attempt - 1);
                    print(_.pId, "KVS write failed, retry in", backoff, "ms");
                    Timer.set(backoff, false, doWrite);
                } else {
                    cntr--;
                    print(_.pId, "KVS write failed after", attempt, "attempts");
                    s.last = null;
                    _.isLp = false;  // Allow main loop to continue even on failure
                }
            }
        });
    }

    doWrite();
}

function fMan() {
    if (_.manu) {
        return;
    }
    _.manu = true;

    let chpH = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 22, 23, 18, 19, 20];
    let eler = [];
    for (let i = 0; i < _.cPer; i++) {
        let hT = (i * c.tPer) + _.hTim;
        hT = hT > 24 ? 24 : hT;
        for (let j = i * c.tPer; j < hT; j++) {
            eler.push([chpH[j], "-"]);
        }
    }
    chpH = null;
    fTmr();
    fdSc(eler);
}

function srtA(arr, sort) {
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

function hErr(msg) {
    _.rtry++;
    if (_.rtry < 3) {
        print(_.pId, "Error, retry in 5 min (attempt", _.rtry, "):", msg);
        Timer.set(300000, false, function() { strt(); });
    } else {
        print(_.pId, "Error after", _.rtry, "attempts, using manual mode:", msg);
        fMan();
    }
    _.isLp = false;
}

function wait(data) {
    if (cntr !== 0) {
        Timer.set(1000, false, wait, data);
        return;
    }
    if (typeof data === "function") {
        data();
    } else {
        data[0](data[1]);
    }
}

function nxHr(adHr) {
    let chkT = c.isFc && c.tPer > 0 ? c.tPer : 24;
    if (chkT === 24) {
        return 21;
    } else {
        let hr = (Math.ceil((new Date(Date.now() + (adHr * 60 * 60 * 1000)).getHours() + 1) / chkT) * chkT) - 1;
        return hr > 23 ? 23 : hr;
    }
}

function updt(ts) {
    let nHr = nxHr(0);
    let now = new Date();
    let yDt = new Date(now - 60 * 60 * 24 * 1000);
    let tDt = new Date(ts * 1000);
    let tTd = tDt.getFullYear() === now.getFullYear() && tDt.getMonth() === now.getMonth() && tDt.getDate() === now.getDate();
    let tYd = tDt.getFullYear() === yDt.getFullYear() && tDt.getMonth() === yDt.getMonth() && tDt.getDate() === yDt.getDate();
    let tAft = tDt.getHours() === nHr && tDt.getMinutes() >= 45 && tTd;
    let isTm = now.getHours() === nHr && now.getMinutes() >= 45;
    return (isTm && !tAft) || !(tTd || tYd);
}

function loop() {
    if (_.isLp) {
        return;
    }
    _.isLp = true;
    if (updt(_.tsPr) || c.isFc && updt(_.tsFc)) {
        strt();
    } else {
        _.isLp = false;
    }
}

function fcTm() {
    let epch = Shelly.getComponentStatus("sys").unixtime;
    if (epch > 0) {
        Timer.clear(t_hd);
        isTm = true;
        print(_.pId, "Time OK:", new Date(epch * 1000));
        Timer.set(Math.floor(Math.random() * 5) * 1000, false, loop);
    } else {
        t_ct++;
        print(_.pId, "No time, waiting...", t_ct);
        if (t_ct > 30 && lNot) {
            loop();
            lNot = false;
        }
        return;
    }
}

// Watchdog functions (simplified)
function f_Wd() {
    Shelly.call('Script.List', null, function (res) {
        if (res) {
            let id = 0;
            let scr = res.scripts;
            res = null;
            for (let i = 0; i < scr.length; i++) {
                if (scr[i].name === "watchdog") {
                    id = scr[i].id;
                    break;
                }
            }
            if (id === 0) {
                Shelly.call('Script.Create', { name: "watchdog" }, putC, { id: id });
            } else {
                Shelly.call('Script.Stop', { id: id }, putC, { id: id });
            }
        }
    });
}

function putC(res, err, msg, data) {
    if (err !== 0) {
        print(_.pId, "Watchdog not created:", msg);
    } else {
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

        let id = res.id > 0 ? res.id : data.id;
        Shelly.call('Script.PutCode', { id: id, code: code }, function (res, err, msg, data) {
            if (err === 0) {
                a_St(data.id);
            } else {
                print(_.pId, "Watchdog code not added:", msg);
            }
        }, { id: id });
    }
}

function a_St(sId) {
    if (!Shelly.getComponentConfig("script", sId).enable) {
        Shelly.call('Script.SetConfig', { id: sId, config: { enable: true } }, function (res, err, msg) {
            if (err !== 0) {
                print(_.pId, "Watchdog autostart not enabled:", msg);
            }
        });
    }
    Shelly.call('Script.Start', { id: sId }, function (res, err, msg) {
        if (err === 0) {
            print(_.pId, "Watchdog started successfully");
            print("// Memory Used:", Shelly.getComponentStatus("script", Shelly.getCurrentScriptId()).mem_used,
                "Peak:", Shelly.getComponentStatus("script", Shelly.getCurrentScriptId()).mem_peak);
        } else {
            print(_.pId, "Watchdog not started:", msg);
        }
    });
    _.isLp = false;
}

// Start the script
t_hd = Timer.set(1000, true, fcTm);
Timer.set(_.freq * 1000, true, loop);