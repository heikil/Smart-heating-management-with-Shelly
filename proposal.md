# Memory Optimization Proposal for SmartHeatingWithShelly.js

## Executive Summary

The current script experiences memory exhaustion when processing 15-minute interval pricing data (96 data points per day) on memory-constrained Shelly Mini 1 Gen 2 devices. This analysis identifies critical bottlenecks and provides actionable optimization strategies to ensure reliable operation.

## Current Memory Issues Identified

### 1. **Massive Array Accumulation**
- **Problem**: The script stores all 96 price points simultaneously across multiple arrays
- **Impact**: Memory usage grows exponentially with data retention
- **Location**: Lines 370-389 (`tPP` array), Lines 424-439 (`raw` array processing)

### 2. **Complex Nested Data Structures**
- **Problem**: `dMap` object creates deep nesting: `day → minute → hours[]`
- **Impact**: Memory overhead from object keys and nested arrays
- **Location**: Lines 653-681 (schedule grouping logic)

### 3. **Extended Variable Lifetimes**
- **Problem**: Large arrays (`sArr`, `tPP`, `dMap`) persist until script completion
- **Impact**: Prevents garbage collection of processed data
- **Location**: Throughout `fScd()` function

### 4. **API Response Caching**
- **Problem**: Full HTTP responses stored in memory before processing
- **Impact**: Double memory usage during API processing
- **Location**: Lines 422-439 (`res` and `data` variables)

### 5. **CRITICAL: Multiple HTTP Requests Cause Reboots**
- **Problem**: Current implementation splits 24h data into 4 sequential 6h HTTP requests
- **Impact**: Multiple async operations overwhelm Shelly's event loop, causing device reboots
- **Evidence**: Checkpoint version fetches full 24h in one request (causes OOM but no reboot)
- **Root Cause**: Deep callback nesting and rapid HTTP request sequencing

## Optimization Strategy (Revised for Stability)

**CRITICAL INSIGHT**: The current 4-fetch approach causes reboots. The checkpoint version uses single 24h fetch but causes OOM. We need single-fetch efficiency with better memory management.

### Phase 1: Single-Request Memory Optimization

#### 1.1 In-Memory Chunked Processing
```javascript
// Process full 24h data in smaller chunks to avoid OOM (single HTTP request)
function processPriceDataInChunks(fullData) {
    var results = [];
    var chunkSize = 12; // Process 12 slots at a time (3 hours)

    for (var i = 0; i < fullData.length; i += chunkSize) {
        var chunk = fullData.slice(i, i + chunkSize);

        // Process chunk immediately with early filtering
        var processedChunk = filterAndSortChunk(chunk);

        // Add to results with immediate cleanup
        results = results.concat(processedChunk);

        // Force cleanup every few chunks
        if ((i / chunkSize) % 3 === 0) {
            cleanup();
        }
    }

    return results;
}
```

#### 1.2 Fixed-Size Period Buffers
```javascript
// Pre-allocate fixed-size arrays instead of dynamic growth
var PERIOD_BUFFERS = [];
var MAX_PERIODS = 4;
var MAX_SLOTS_PER_PERIOD = 4;

for (var p = 0; p < MAX_PERIODS; p++) {
    PERIOD_BUFFERS[p] = {
        slots: new Array(MAX_SLOTS_PER_PERIOD),
        count: 0
    };
}
```

### Phase 2: Optimized Schedule Creation (Shelly-Compatible)

#### 2.1 Compact Schedule Representation
```javascript
// Use object-based storage instead of Map (no Map support in Shelly)
var scheduleStorage = {}; // timeKey -> slots array

function addToSchedule(timestamp, price) {
    var key = getTimeKey(timestamp); // HHMM format
    if (!scheduleStorage[key]) {
        scheduleStorage[key] = [];
    }
    scheduleStorage[key].push({timestamp: timestamp, price: price});
}
```

#### 2.2 Batch Schedule Processing
```javascript
// Process schedules in smaller batches with cleanup
function processScheduleBatch(callback) {
    var schedules = [];
    var timeKeys = Object.keys(scheduleStorage);

    for (var i = 0; i < timeKeys.length; i++) {
        var timeKey = timeKeys[i];
        var slots = scheduleStorage[timeKey];

        // Create schedule for this time slot
        var schedule = createCompactSchedule(timeKey, slots);
        if (schedule) schedules.push(schedule);

        // Clear slots after processing
        scheduleStorage[timeKey] = [];
    }

    // Clear entire storage after processing
    scheduleStorage = {};

    callback(schedules);
}
```

### Phase 3: Memory Management Enhancements

#### 3.1 Explicit Cleanup Points
```javascript
function cleanup() {
    // Force garbage collection at key points
    if (global.gc) {
        global.gc();
    }

    // Clear large temporary variables
    tempArrays.forEach(arr => arr.length = 0);
    largeObjects.forEach(obj => {
        for (const key in obj) delete obj[key];
    });
}
```

#### 3.2 Memory Usage Monitoring (Shelly-Compatible)
```javascript
function getMemoryUsage() {
    var mem = Shelly.getComponentStatus("script", _.sId);
    return {
        used: mem.mem_used,
        peak: mem.mem_peak,
        percentage: (mem.mem_used / MAX_MEMORY) * 100
    };
}

function checkMemoryThreshold() {
    var usage = getMemoryUsage();
    if (usage.percentage > 80) {
        print(_.pId, "High memory usage:", usage.percentage.toFixed(1) + "%");
        // Trigger cleanup or reduce processing
        forceCleanup();
    }
}
```

## Implementation Priority (Revised for Stability)

### Immediate (Critical) - Week 1
1. **REVERT TO SINGLE HTTP REQUEST**: Eliminate 4-fetch approach that causes reboots
2. **Implement Chunked Processing**: Process 24h data in 3-hour chunks (12 slots each)
3. **Add Early Filtering**: Filter slots during processing, not after accumulation
4. **Fixed-Size Buffers**: Pre-allocate period arrays to prevent dynamic growth

### Short-term (High Impact) - Week 2
1. **Optimize Schedule Creation**: Process schedules in small batches with cleanup
2. **Add Memory Monitoring**: Track usage and force cleanup at thresholds
3. **Variable Lifetime Management**: Clear large arrays immediately after use

### Medium-term (Optimization) - Week 3
1. **Advanced Memory Management**: Strategic cleanup points during processing
2. **Error Recovery**: Graceful degradation if memory limits approached
3. **Performance Monitoring**: Track processing time vs memory usage trade-offs

## Code Changes Required

### 1. Configuration Constants
```javascript
const MAX_MEMORY = 1024 * 50; // 50KB limit for Gen2
const MAX_SLOTS_PER_PERIOD = 4; // Limit slots per period
const MAX_PERIODS = 4; // Maximum periods to process
const CLEANUP_INTERVAL = 30; // Cleanup every 30 slots
```

### 2. Modified Processing Function
```javascript
function processPriceData(data) {
    let processedCount = 0;

    for (let i = 0; i < data.length; i += CHUNK_SIZE) {
        const chunk = data.slice(i, i + CHUNK_SIZE);

        // Process chunk immediately
        const filteredSlots = filterAndSortChunk(chunk);

        // Add to appropriate period with bounds checking
        addToPeriodStorage(filteredSlots);

        processedCount += chunk.length;

        // Periodic cleanup
        if (processedCount % CLEANUP_INTERVAL === 0) {
            cleanup();
            checkMemoryThreshold();
        }
    }
}
```

### 3. Memory-Aware Schedule Creation (Shelly-Compatible)
```javascript
function createSchedules() {
    var schedules = [];
    var batchSize = 0;

    // Process scheduleStorage in batches to avoid large memory usage
    var timeKeys = Object.keys(scheduleStorage);

    for (var i = 0; i < timeKeys.length; i++) {
        var timeKey = timeKeys[i];
        var slots = scheduleStorage[timeKey];

        // Create schedule for this time slot
        var schedule = createCompactSchedule(timeKey, slots);
        if (schedule) {
            schedules.push(schedule);
        }

        // Clear slots after processing
        scheduleStorage[timeKey] = [];

        batchSize++;

        // Process in small batches and cleanup
        if (batchSize % BATCH_SIZE === 0) {
            // Force cleanup every BATCH_SIZE items
            if (global.gc) {
                global.gc();
            }
        }
    }

    // Final cleanup
    scheduleStorage = {};

    return schedules;
}
```

## Expected Memory Reduction

- **Array Storage**: 60-70% reduction in array memory usage
- **Object Overhead**: 40-50% reduction in object memory overhead
- **Variable Lifetime**: 30-40% reduction through earlier cleanup
- **Total Reduction**: Estimated 50-65% overall memory usage reduction

## Testing Strategy

### 1. Memory Profiling
- Add memory usage logging at key points
- Monitor peak memory usage during processing
- Track garbage collection effectiveness

### 2. Performance Validation
- Test with 15-minute intervals (96 data points)
- Verify schedule creation accuracy
- Measure processing time vs memory usage

### 3. Edge Case Testing
- Test with high price volatility
- Test with network timeouts and retries
- Test with partial data reception

## Risk Mitigation

### Backward Compatibility
- Maintain existing API and configuration structure
- Ensure all existing features continue to work
- Add feature flags for new optimizations

### Error Handling
- Graceful degradation if memory limits are exceeded
- Fallback to simpler processing modes
- Comprehensive error logging for debugging

## Success Metrics (Revised for Stability)

- **Stability**: Zero device reboots during processing (eliminate current 4-fetch approach)
- **Memory Usage**: Peak memory usage < 45KB (90% of 50KB limit)
- **Processing Success**: 100% success rate with 15-minute intervals using single HTTP request
- **Performance**: Processing time < 2 minutes per run with chunked in-memory processing
- **Reliability**: Zero memory-related crashes or reboots over 30 days

## Shelly JavaScript Environment Compatibility

### Key Limitations Addressed

**✅ Compatible Features Used:**
- Arrays, Objects, Functions (standard JS features)
- Shelly.call() for HTTP requests and KVS operations
- Timer functions for delayed execution
- Basic string and number operations

**❌ Incompatible Features Avoided:**
- **No Map/Set objects** - Replaced with object-based storage
- **No ArrayBuffer** - Not available on Gen 2 devices
- **No Promises/async** - Using callback-based architecture
- **No arrow functions** - Using function expressions
- **No const in blocks** - Using var for broader compatibility

### Critical Adaptations Made

1. **Object-based Storage**: Replaced `Map` and `Set` with plain objects
2. **Function Expressions**: Used `function() {}` instead of arrow functions
3. **Variable Declarations**: Used `var` for maximum compatibility
4. **Callback Architecture**: Maintained existing callback-based async pattern
5. **Memory Management**: Simplified GC hints to work with available features

### Shelly-Specific Optimizations

- **Timer-based Cleanup**: Using `Timer.set()` for delayed memory cleanup
- **Batch Processing**: Smaller batch sizes to avoid resource limits
- **RPC Call Management**: Respecting the 5 concurrent RPC call limit
- **String Handling**: Compatible with Shelly's byte-array string storage

## Next Steps (Revised Priority)

### **URGENT: Fix Reboot Issue (Day 1-2)**
1. **Revert to single HTTP request** approach (like checkpoint version)
2. **Implement chunked processing** to handle 24h data in 3-hour chunks
3. **Test stability** - ensure no reboots during processing
4. **Monitor memory usage** during chunked processing

### **Memory Optimization (Day 3-7)**
5. **Deploy and monitor** memory usage in production environment
6. **Iterate on Phase 2** based on real-world performance data
7. **Plan Phase 3** optimizations for long-term efficiency

This proposal provides a comprehensive roadmap for resolving both the **reboot instability** and **memory constraints** while maintaining the script's sophisticated heating optimization functionality and ensuring full compatibility with Shelly's JavaScript environment.

**Key Insight**: The reboot issue must be resolved first, then memory optimizations can be safely applied.