// Shelly-compatible CSV parsing test
function testParse() {
    // Simulate first row from CSV
    let testLine = '"1760122800";"10.10.2025 22:00";"96"';
    print("Test line:", testLine);

    // Split by semicolon (same as in parseCSVOld)
    let parts = testLine.split(";");
    print("Split parts:", parts);
    print("Parts length:", parts.length);

    if (parts.length >= 3) {
        // Extract UTC timestamp (remove quotes)
        let utcTsStr = parts[0];
        print("UTC timestamp string:", utcTsStr);
        let utcTs = Number(utcTsStr.substring(1, utcTsStr.length - 1)); // Remove surrounding quotes
        print("UTC timestamp number:", utcTs);

        // Extract price (remove quotes and convert European decimal)
        let priceStr = parts[2];
        print("Price string with quotes:", priceStr);
        priceStr = priceStr.substring(1, priceStr.length - 1); // Remove surrounding quotes
        print("Price string without quotes:", priceStr);

        let price = Number(priceStr.replace(",", "."));
        print("Price after replace(',', '.'): ", price);
        print("Is price NaN?", isNaN(price));

        if (!isNaN(utcTs) && !isNaN(price)) {
            print("SUCCESS: Valid data - ts:", utcTs, "price:", price);
        } else {
            print("ERROR: Invalid data - ts:", utcTs, "price:", price);
        }
    }
}

// Test with European decimal
function testEuropeanDecimal() {
    let testCases = ["96", "72,6", "55,4", "-0,01"];

    testCases.forEach(function(testStr) {
        print("Testing:", testStr);
        let result = Number(testStr.replace(",", "."));
        print("Result:", result, "isNaN:", isNaN(result));
    });
}

// Test actual CSV data parsing
function testActualCSV() {
    // Simulate CSV response body (first few lines)
    let csvBody = '"Ajatempel (UTC)";"Kuupev (Eesti aeg)";"NPS Eesti"\n';
    csvBody += '"1760122800";"10.10.2025 22:00";"96"\n';
    csvBody += '"1760123700";"10.10.2025 22:15";"72,6"\n';
    csvBody += '"1760124600";"10.10.2025 22:30";"72,59"';

    print("Testing actual CSV parsing:");
    let lines = csvBody.split("\n");

    // Skip header line
    for (let i = 1; i < lines.length; i++) {
        let line = lines[i].trim();
        if (!line) continue;

        print("Processing line:", line);
        let parts = line.split(";");

        if (parts.length >= 3) {
            // Extract UTC timestamp (remove quotes)
            let utcTsStr = parts[0];
            let utcTs = Number(utcTsStr.substring(1, utcTsStr.length - 1));

            // Extract price (remove quotes and convert European decimal)
            let priceStr = parts[2];
            priceStr = priceStr.substring(1, priceStr.length - 1);
            let price = Number(priceStr.replace(",", "."));

            print("  Parsed - ts:", utcTs, "price_str:", priceStr, "price_num:", price, "isNaN:", isNaN(price));
        }
    }
}

// Run tests
testParse();
print("---");
testEuropeanDecimal();
print("---");
testActualCSV();