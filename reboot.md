# Reboot Issue Analysis

## Summary
The current version of `SmartHeatingWithShelly.js` causes the Shelly device to reboot, whereas the checkpoint version `SmartHeatingWidthShelly-reboot-issue.js` does not.

## Key Changes Since Checkpoint

### 1. Configuration Loading (`memC` function)
- **Change**: Added type validation and default values for KVS-loaded configuration data.
- **Before**: Direct assignment `c.tPer = dt.tper;` which could set `undefined` if KVS key missing.
- **After**: `c.tPer = (typeof dt.tper === 'number' && dt.tper >= 0 && dt.tper <= 24) ? dt.tper : 24;`
- **Potential Impact**: Ensures valid data, but if KVS corruption or unexpected types, might change behavior. Unlikely to cause reboots.

### 2. Electricity Price Fetching (`gEle` function)
- **Major Change**: Completely rewrote the data fetching logic.
- **Before**: Fetched full 24h window for both min-max and period modes, processed in one go.
- **After**: Always splits into 4 sequential 6h fetches, processing each quarter immediately.
- **Specific Changes**:
  - Removed conditional full fetch vs. split fetch.
  - Introduced `fetchQuarter` function (renamed from `fetchHalf`).
  - Chained 4 HTTP.GET calls sequentially with callbacks.
  - Process data from each quarter right after fetch, then free memory.

## Potential Causes of Rebooting

### 1. Increased Asynchronous Operations
- **Issue**: 4 sequential HTTP requests instead of 1 or 2.
- **Impact**: Shelly devices have limited resources. Multiple async operations might overwhelm the event loop or RPC system, causing system instability or reboots.

### 2. Callback Chain Depth
- **Issue**: Deep callback nesting: `fetchQuarter` -> callback -> `fetchQuarter` -> ... up to 4 levels.
- **Impact**: In constrained JS environments, deep recursion or callback stacks can cause stack overflows, leading to device reboots.

### 3. Memory Management Issues
- **Issue**: Although designed to free memory (`res = null`, `body = null`), the accumulation of `eler` array and `topPerPeriod` across 4 fetches might still peak high.
- **Impact**: If garbage collection doesn't run timely, memory could spike, causing OOM and reboot.

### 4. HTTP Request Frequency
- **Issue**: 4 rapid HTTP requests in sequence.
- **Impact**: Network stack or SSL handling might not handle the load, causing system crashes.

### 5. Error Handling
- **Before**: Single fetch with error handling.
- **After**: If one quarter fails, it calls `hErr`, which might trigger retries or manual mode, but with multiple fetches, partial failures could lead to inconsistent state.

## Latest Changes

- **Split into 4 fetches**: Changed to four 6h fetches to reduce memory usage per request (each ~2000 bytes instead of 8000).
- **Added delays**: 5-second delays between fetches to allow more time for garbage collection and prevent system overload.
- **Added logging**: Print number of raw entries processed per fetch.
- **Enhanced debug logging**: Added prints for processing status, parsed entries, and fetch progress.
- **Inlined processing**: Moved data processing directly into the HTTP callback to allow earlier garbage collection of response body.
- **Fixed data extraction**: Corrected JSON data access to use `data[c.cnty]` instead of `data`, as the API returns data per country.
- **Added detailed logging**: Extensive debug prints in the HTTP callback to pinpoint where OOM occurs.
- **Renamed long functions and variables**: Shortened names to 4 letters or less (e.g., parseEleringPrices -> prsE, processRaw -> prcR, topPerPeriod -> tPP) to save memory.
- **Removed unused code**: Deleted virtual component functions and pack() function to reduce script size and memory usage.

## Recommendations

1. **Monitor logs**: Check for the new debug messages to see execution flow.
2. **Test stability**: If reboots persist, further reduce to single fetch or add more delays.
3. **Memory monitoring**: Watch for OOM errors in logs.
4. **Incremental testing**: If stable, consider optimizing further.
5. **Naming conventions**: Use only function and variable names of 4 letters or less to save memory, as longer names consume more heap space.

## Checkpoint Version Behavior
- `SmartHeatingWidthShelly-reboot-issue.js` fetches full 24h (16KB) and processes in one go, which causes OOM but doesn't reboot - likely because the single operation doesn't trigger system-level instability.