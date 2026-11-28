# NaN Error Analysis and Fix Plan

## Problem Statement
The script is getting "Invalid period index: -1" errors and prices are showing as NaN, causing no heating schedules to be created.

## Current Log Analysis
From the latest log:
- **Optimization window**: Tue Oct 14 2025 22:00 to Wed Oct 15 2025 22:00 (Estonian local)
- **CSV data timestamps**: 1760468400 to 1760544000 (UTC)
- **Period calculation**: All timestamps result in period index -1
- **Prices**: All showing as NaN

## Root Cause Analysis

### 1. Period Index Calculation Issue
Looking at the log:
```
Invalid period index: -1 for timestamp: 1760382000 sLE: 1760468400 pDr: 86400 cPer: 1
```

The issue is that `sLE` (start of optimization window) is calculated as `1760468400` (Tue Oct 14 2025 22:00 UTC), but the CSV data contains timestamps starting from `1760382000` (Tue Oct 14 2025 19:00 UTC).

**Formula**: `pI = Math.floor((ts - sLE) / pDr)`
- `ts = 1760382000` (19:00 UTC)
- `sLE = 1760468400` (22:00 UTC)
- `pDr = 86400` (24 hours in seconds)
- Result: `(1760382000 - 1760468400) / 86400 = -1` → period index = -1

### 2. Price Parsing Issue
The prices are showing as NaN because the CSV parsing is not correctly extracting the price values from the CSV format.

## CSV Data Structure Analysis
From `eleringcsv.csv`:
```
"Ajatempel (UTC)";"Kuupev (Eesti aeg)";"NPS Eesti"
"1760122800";"10.10.2025 22:00";"96"
"1760123700";"10.10.2025 22:15";"72,6"
```

The CSV has:
1. **UTC timestamp** (first column)
2. **Local time string** (second column) - "DD.MM.YYYY HH:MM"
3. **Price** (third column) - European decimal format with comma

## Current Parsing Logic Issues

### 1. Wrong Column Access
In `parseCSVOld()`, the code is trying to parse local time from the second column, but the current CSV structure is:
- Column 0: UTC timestamp
- Column 1: Local time string
- Column 2: Price

But the parsing logic assumes:
- Column 0: UTC timestamp
- Column 1: Price (after skipping local time)

### 2. Price Extraction Logic
The current logic in `parseCSVOld()`:
```javascript
// Skip to local time column
aPos = body.indexOf(";\"", aPos) + 2;
// Parse local time string "DD.MM.YYYY HH:MM"
let localTimeStr = body.substring(aPos, body.indexOf("\"", aPos));
let localTs = parseLocalTime(localTimeStr);

// Skip local time, find price
aPos = body.indexOf(";\"", aPos) + 2;
aPos = body.indexOf(";\"", aPos) + 2; // Find price
pric += Number(body.substring(aPos, body.indexOf("\"", aPos)).replace(",", "."));
```

This is overly complex and assumes a different CSV structure than what we're getting.

## Fix Plan

### Step 1: Simplify CSV Parsing
Since we have UTC timestamps directly in the first column, we don't need the complex local time parsing. The CSV structure is:
- Column 0: UTC timestamp (direct)
- Column 1: Local time (ignore)
- Column 2: Price (parse this)

### Step 2: Fix Price Extraction
Use a simpler approach to extract the price from the third column.

### Step 3: Verify Period Calculation
Ensure the optimization window calculation matches the CSV data range.

### Step 4: Test with Sample Data
Use the provided `eleringcsv.csv` to test the parsing logic.

## Implementation Steps

1. **Update `parseCSVOld()` function** to correctly parse the CSV structure
2. **Simplify price extraction** to handle European decimal format
3. **Verify optimization window** calculation matches CSV data
4. **Test parsing** with the sample CSV data
5. **Debug period index** calculation if still failing

## Expected Outcome
- CSV parsing should extract correct UTC timestamps and prices
- Period indices should be calculated correctly (0, 1, 2, etc.)
- Prices should be valid numbers, not NaN
- Heating schedules should be created successfully