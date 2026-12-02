"""Tariff reference data (versioned, with sources) and what a bill shows about how it was charged.

Reference data lives in app/tariffs/reference as JSON, one file per utility,
each with its schedule versions, the dates they apply from and their sources.
Peak-hour timings, TOU rates and residential single-rate slabs are separate files. The rates are shown for reference only; no bill is calculated with them.
"""
