'use strict';
// Uganda time (UTC+3, no daylight saving). "Today" must change at midnight in
// Gulu, not at 3am as it does with the server's UTC clock.
const TIMEZONE = 'Africa/Kampala';
const OFFSET_MS = 3 * 3600 * 1000;
// A Date whose getUTC* values read as Ugandan wall-clock time.
const shifted = (ms = Date.now()) => new Date(ms + OFFSET_MS);
const ymd = (ms = Date.now()) => shifted(ms).toISOString().slice(0, 10);
module.exports = { TIMEZONE, shifted, ymd };
