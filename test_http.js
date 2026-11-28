// Test HTTP call for 24-hour Elering CSV data
// Single callback, parse all 96 prices and timestamps

print("Test HTTP 24h: Starting 24-hour Elering CSV test");

let testUrl = "https://dashboard.elering.ee/api/nps/price/csv?fields=ee&start=2025-10-14T22:00Z&end=2025-10-15T10:00Z";

print("Test HTTP 24h: URL:", testUrl);
print("Test HTTP 24h: About to call Shelly.call HTTP.GET");

Shelly.call("HTTP.GET", { url: testUrl, timeout: 10, ssl_ca: "*" }, function (res, err) {
    print("Test HTTP 24h: HTTP CALLBACK EXECUTED - err:", err, "res exists:", !!res);

    if (err != 0 || res === null || res.code != 200 || !res.body_b64) {
        print("Test HTTP 24h: HTTP ERROR - err:", err, "code:", res ? res.code : "no response");
        return;
    }

    print("Test HTTP 24h: HTTP SUCCESS - decoding base64");
    let decodedBody = atob(res.body_b64);
    print("Test HTTP 24h: Decoded body length:", decodedBody.length);
    print("Test HTTP 24h: Raw decoded body:");
    print(decodedBody);

    // Parse CSV data
    let raw = [];
    let lines = decodedBody.split("\n");
    print("Test HTTP 24h: Split into", lines.length, "lines");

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
                raw.push([utcTs, price]);
            }
        }
    }

    print("Test HTTP 24h: Parsed", raw.length, "price entries");

    // Print sample entries to verify parsing works
    print("Test HTTP 24h: Sample entries:");
    print("Entry 0 (first) - Time:", new Date(raw[0][0] * 1000).toISOString(), "Price:", raw[0][1]);
    print("Entry 10 (middle) - Time:", new Date(raw[10][0] * 1000).toISOString(), "Price:", raw[10][1]);
    print("Entry", raw.length - 1, "(last) - Time:", new Date(raw[raw.length - 1][0] * 1000).toISOString(), "Price:", raw[raw.length - 1][1]);

    // Now test the data structure processing like in the main script
    print("Test HTTP 24h: Processing data like main script...");

    // Simulate the main script's data processing
    let processedData = [];
    for (let i = 0; i < raw.length; i++) {
        let item = raw[i];
        let ts = item[0];  // timestamp
        let pric = item[1]; // price

        // Add to processed data (simulating addToPer logic)
        processedData.push([ts, pric]);
    }

    print("Test HTTP 24h: Processed", processedData.length, "entries");
    print("Test HTTP 24h: Sample processed entries:");
    print("Proc 0 (first) - Time:", new Date(processedData[0][0] * 1000).toISOString(), "Price:", processedData[0][1]);
    print("Proc 10 (middle) - Time:", new Date(processedData[10][0] * 1000).toISOString(), "Price:", processedData[10][1]);
    print("Proc", processedData.length - 1, "(last) - Time:", new Date(processedData[processedData.length - 1][0] * 1000).toISOString(), "Price:", processedData[processedData.length - 1][1]);

    print("Test HTTP 24h: Memory check - raw array length:", raw.length);
    print("Test HTTP 24h: Test completed successfully");
});

print("Test HTTP 24h: Shelly.call completed, waiting for callback");