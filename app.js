
// Castward - Production Client Application (Local Hourly Forecast, NWS Alerts & Persistence)
const STORAGE_KEY = "castward_user_state_v1";

function getDefaultDateString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDefaultStartTimeString() {
  const now = new Date();
  now.setMinutes(now.getMinutes() + 30);
  now.setMinutes(now.getMinutes() >= 30 ? 30 : 0, 0, 0);
  const hours = String(now.getHours()).padStart(2, "0");
  const mins = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${mins}`;
}

const defaultState = {
  location: {
    name: "Chicago, IL",
    lat: 41.8818,
    lon: -87.6232
  },
  units: "F",
  activity: "run-walk",
  clothingPref: "usual",
  manualOverrides: {},
  selectedFeelingTag: "😄 Layering worked",
  annotations: [],
  savedRun: null,
  runStarted: false,
  runStartedAt: null,
  runCompleted: false,
  timeBlocks: []
};

let appState = loadState();
let weatherState = {
  loading: true,
  error: null,
  source: "Loading...",
  retrievedAt: "Fetching live forecast...",
  alertStatus: "checking", // "clear" | "active" | "failed"
  alertHeadline: "Checking active weather alerts...",
  sunByDate: {},
  hours: [] // { timeISO, dateStr, hour24, tempF, rain, precipMm, windSpeedMph, windSpeedLabel, windDir, shortForecast, humidity }
};

let previousScreen = "screen-home";
let runTimerInterval = null;
let comparedSlots = { slot1Time: "06:30", slot2Time: "07:30", slot3Time: "08:30", slot1Date: "", slot2Date: "", slot3Date: "" };
let weatherRequestId = 0;

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function percent(value) {
  return Number.isFinite(value) ? `${value}%` : "Unavailable";
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(defaultState);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(defaultState),
      ...parsed,
      location: { ...defaultState.location, ...(parsed.location || {}) },
      manualOverrides: parsed.manualOverrides || {},
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      timeBlocks: Array.isArray(parsed.timeBlocks) 
        ? parsed.timeBlocks 
        : structuredClone(defaultState.timeBlocks) 
    };
  } catch {
    return structuredClone(defaultState);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  } catch (err) {
    console.warn("Unable to save state to localStorage:", err);
  }
}

function formatTemp(tempF) {
  if (tempF === null || tempF === undefined || Number.isNaN(tempF)) return "--";
  if (appState.units === "C") {
    const c = Math.round(((tempF - 32) * 5) / 9);
    return `${c}°C`;
  }
  return `${Math.round(tempF)}°F`;
}

function formatDateLabel(dateInputStr) {
  if (!isValidCalendarDate(dateInputStr)) return "Date unavailable";
  const dateObj = new Date(`${dateInputStr}T00:00:00Z`);
  return dateObj.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric"
  });
}

// 1. Screen Navigation
function showScreen(screenId) {
  if (["screen-window", "screen-forecast", "screen-compare", "screen-hourly", "screen-clothing", "screen-indoor"].includes(screenId) && !requireValidPlan()) return;
  const currentActive = document.querySelector(".screen.active");
  if (currentActive && currentActive.id !== screenId && screenId === "screen-hourly") {
    previousScreen = currentActive.id;
  }

  document.querySelectorAll(".screen").forEach((screen) => {
    screen.classList.toggle("active", screen.id === screenId);
  });

  const navMap = {
    "screen-home": "screen-home",
    "screen-location": "screen-home",
    "screen-plan": "screen-home",
    "screen-window": "screen-home",
    "screen-forecast": "screen-home",
    "screen-compare": "screen-home",
    "screen-hourly": "screen-home",
    "screen-clothing": "screen-clothing",
    "screen-saved": "screen-saved",
    "screen-indoor": "screen-saved",
    "screen-preferences": "screen-preferences"
  };
  const activeNavTarget = navMap[screenId] || "screen-home";
  document.querySelectorAll(".nav-pills .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.target === activeNavTarget);
  });
}

document.addEventListener("click", (e) => {
  const navTrigger = e.target.closest("[data-target]");
  if (navTrigger) {
    e.preventDefault();
    if (["btn-save-clothing", "btn-confirm-indoor"].includes(navTrigger.id) && !requireValidPlan()) return;
    if (navTrigger.id === "btn-save-clothing") {
      updateSavedClothingSummary();
      saveState();
    }
    if (navTrigger.id === "btn-confirm-indoor") {
      const summary = getCurrentRunSummary();
      summary.status = "Indoor session";
      appState.savedRun = summary;
      saveState();
      renderSavedRun();
    }
    showScreen(navTrigger.dataset.target);
    return;
  }

  const backTrigger = e.target.closest(".js-back-btn");
  if (backTrigger) {
    e.preventDefault();
    showScreen(previousScreen);
  }
});

// 2. Time Helpers
function parseTimeToMinutes(timeStr) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timeStr)) return null;
  const [hours, minutes] = timeStr.split(":").map(Number);
  return hours * 60 + minutes;
}

function isValidCalendarDate(dateStr) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && dateStr.slice(0, 4) !== "0000"
    ? new Date(`${dateStr}T00:00:00Z`) : null;
  return Boolean(date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === dateStr);
}

function validatePlanValues({ dateStr, startTime, duration, homeBy }) {
  const errors = {};
  if (!isValidCalendarDate(dateStr)) {
    errors["run-date-input"] = "Choose a valid calendar date.";
  }
  const startMins = parseTimeToMinutes(startTime);
  if (startMins === null) errors["start-time-input"] = "Enter a valid start time.";
  const minutes = Number(duration);
  if (!/^\d+$/.test(duration) || !Number.isInteger(minutes) || minutes < 5 || minutes > 300 || minutes % 5 !== 0) {
    errors["duration-input"] = "Enter a duration from 5 to 300 minutes in steps of 5.";
  }
  if (homeBy !== "" && parseTimeToMinutes(homeBy) === null) errors["home-by-input"] = "Enter a valid Home by time or leave it empty.";
  // Comparisons and the 24-hour view must also stay within four-digit years.
  if (!Object.keys(errors).length) {
    const lastDate = new Date(`${dateStr}T00:00:00Z`);
    lastDate.setUTCMinutes(Math.max(startMins + minutes + 60, Math.floor(startMins / 60) * 60 + 23 * 60));
    if (lastDate.getUTCFullYear() > 9999) errors["run-date-input"] = "Choose a date whose run and hourly view finish before year 10000.";
  }
  return { valid: !Object.keys(errors).length, errors, dateStr, startMins, duration: minutes,
    homeByMins: deadlineMinutes(parseTimeToMinutes(homeBy), startMins) };
}

function readRunPlan() {
  const value = id => document.getElementById(id)?.value ?? "";
  const plan = validatePlanValues({ dateStr: value("run-date-input"), startTime: value("start-time-input"),
    duration: value("duration-input"), homeBy: value("home-by-input") });
  for (const id of ["run-date-input", "start-time-input", "duration-input", "home-by-input"]) {
    if (document.getElementById(id)?.validity?.badInput) plan.errors[id] = "Complete or correct this field.";
  }
  plan.valid = !Object.keys(plan.errors).length;
  return plan;
}

function requireValidPlan() {
  const plan = readRunPlan();
  if (plan.valid) return true;
  updateRunCalculations();
  showScreen("screen-plan");
  document.getElementById(Object.keys(plan.errors)[0])?.focus();
  return false;
}

function renderInvalidPlan(plan) {
  const message = Object.values(plan.errors).join(" ");
  for (const id of ["expected-finish", "window-summary-time", "forecast-summary-time", "window-home-by",
    "win-temp", "win-rain", "win-wind", "temp-value", "rain-value", "wind-value", "clothing-time-label",
    "compare-duration-label", "compare-homeby-label", "compare-slot1-title", "compare-slot2-title", "compare-slot3-title", 
    "compare-slot1-deadline", "compare-slot2-deadline", "compare-slot3-deadline", "indoor-saved-window", "indoor-saved-meta"]) { 
    document.getElementById(id).textContent = "--";
  }
  for (const id of ["home-weather-preview", "plan-return-status", "window-status-desc", "alert-desc",
    "compare-slot1-desc", "compare-slot2-desc", "compare-slot3-desc", "compare-tradeoff-text", "saved-plan-header"]) { 
    document.getElementById(id).textContent = `Check run details. ${message}`;
  }
  for (const id of ["window-status-title", "alert-title"]) document.getElementById(id).textContent = "Check run details";
  for (const id of ["window-status-card", "alert-box", "compare-card-1", "compare-card-2", "compare-card-3"]) { 
    const el = document.getElementById(id);
    el.classList.remove("danger", "caution", "clear");
    el.classList.add("neutral-banner");
  }
  for (const id of ["compare-badge-1", "compare-badge-2", "compare-badge-3"]) document.getElementById(id).textContent = "Unavailable"; 
  document.getElementById("late-return-box").classList.add("hidden");
  document.getElementById("hourly-cards-grid").textContent = "Check run details before viewing the forecast.";
  updateClothingRecommendations(NaN, "invalid");
  document.getElementById("clothing-weather-label").textContent = "Check run details";
  document.getElementById("clothing-reason-text").textContent = "Correct run details before using clothing recommendations.";
}

// A Home by clock time earlier than the start belongs to the following day.
function deadlineMinutes(homeBy, start) {
  return homeBy === null ? null : homeBy < start ? homeBy + 1440 : homeBy;
}

function formatMinutesTo12Hr(totalMinutes) {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hours24 = Math.floor(normalized / 60);
  const mins = normalized % 60;
  const period = hours24 >= 12 ? "p.m." : "a.m.";
  const hours12 = hours24 % 12 || 12;
  const paddedMins = String(mins).padStart(2, "0");
  return `${hours12}:${paddedMins} ${period}`;
}

function formatSunTimeISO(isoStr) {
  if (!isoStr || typeof isoStr !== "string" || !isoStr.includes("T")) return "--";
  const timePart = isoStr.split("T")[1];
  const [hh, mm] = timePart.split(":").map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return "--";
  return formatMinutesTo12Hr(hh * 60 + mm); 
}

function formatMinutesTo24HrInput(totalMinutes) {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hours24 = String(Math.floor(normalized / 60)).padStart(2, "0");
  const mins = String(normalized % 60).padStart(2, "0");
  return `${hours24}:${mins}`;
}

const DAY_NAMES_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]; 

function getDayOfWeekForDateStr(dateStr) { 
  if (!isValidCalendarDate(dateStr)) return null; 
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay(); 
} 

function formatDaysSummary(days = []) { 
  if (!Array.isArray(days) || days.length === 0) return "No days selected"; 
  if (days.length === 7) return "Every day"; 
  const sorted = [...days].sort((a, b) => a - b); 
  if (JSON.stringify(sorted) === JSON.stringify([1, 2, 3, 4, 5])) return "Mon-Fri"; 
  if (JSON.stringify(sorted) === JSON.stringify([0, 6])) return "Sat-Sun"; 
  return sorted.map((d) => DAY_NAMES_SHORT[d]).join(", "); 
} 

function getMatchingTimeBlockAtMinute(dateStr, minuteOfDay) { 
  const blocks = Array.isArray(appState.timeBlocks) ? appState.timeBlocks : []; 
  const normMin = ((minuteOfDay % 1440) + 1440) % 1440; 
  const dayOffset = Math.floor(minuteOfDay / 1440); 
  const checkDateStr = dayOffset === 0 ? dateStr : dateAtOffset(dateStr, dayOffset * 1440); 
  const dayOfWeek = getDayOfWeekForDateStr(checkDateStr); 
  if (dayOfWeek === null) return null; 
  for (const block of blocks) { 
    if (!block.enabled || !Array.isArray(block.days) || !block.days.includes(dayOfWeek)) continue; 
    if (block.startMins < block.endMins) { 
      if (normMin >= block.startMins && normMin < block.endMins) return block; 
    } else if (block.startMins > block.endMins) { 
      if (normMin >= block.startMins || normMin < block.endMins) return block; 
    } 
  } 
  return null; 
} 

function findOverlappingTimeBlock(dateStr, startMins, durationMins) { 
  for (let m = startMins; m < startMins + durationMins; m += 15) { 
    const match = getMatchingTimeBlockAtMinute(dateStr, m); 
    if (match) return match; 
  } 
  return getMatchingTimeBlockAtMinute(dateStr, startMins + durationMins - 1); 
} 

// 3. Weather Formatting & Precipitation Intensity Helpers
function degreesToCardinal(deg) {
  if (deg === null || deg === undefined) return "";
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return dirs[Math.round(deg / 22.5) % 16];
}

function wmoCodeToText(code) {
  const map = {
    0: "Clear Sky",
    1: "Mainly Clear",
    2: "Partly Cloudy",
    3: "Overcast",
    45: "Foggy",
    48: "Rime Fog",
    51: "Light Drizzle",
    53: "Moderate Drizzle",
    55: "Dense Drizzle",
    56: "Light Freezing Drizzle",
    57: "Dense Freezing Drizzle",
    61: "Slight Rain",
    63: "Moderate Rain",
    65: "Heavy Rain",
    66: "Light Freezing Rain",
    67: "Heavy Freezing Rain",
    71: "Light Snow",
    73: "Moderate Snow",
    75: "Heavy Snow",
    77: "Snow Grains",
    80: "Slight Rain Showers",
    81: "Moderate Rain Showers",
    82: "Heavy Rain Showers",
    85: "Slight Snow Showers",
    86: "Heavy Snow Showers",
    95: "Thunderstorm",
    96: "Thunderstorm With Hail",
    99: "Severe Thunderstorm"
  };
  return map[code] || (Number.isFinite(code) ? "Mixed Conditions" : "Conditions unavailable");
}

function formatPrecipIntensity(precipMm, popPercent) {
  if (!Number.isFinite(precipMm)) {
    return { label: "Amount unavailable", amountText: "Amount unavailable", shortText: "Amount unavailable" };
  }
  if (popPercent < 10 && precipMm < 0.1) {
    return {
      label: "Dry",
      amountText: appState.units === "C" ? "0.0 mm/hr" : "0.00 in/hr",
      shortText: "Dry"
    };
  }

  const inches = precipMm / 25.4;
  const amountText =
    appState.units === "C"
      ? `${precipMm < 0.1 ? "<0.1" : precipMm.toFixed(1)} mm/hr`
      : `${inches < 0.01 ? "<0.01" : inches.toFixed(2)} in/hr`;

  if (precipMm < 0.25) {
    return {
      label: "Trace / mist",
      amountText,
      shortText: `Trace (${amountText})`
    };
  }
  if (precipMm < 2.5) {
    return {
      label: "Light rain",
      amountText,
      shortText: `Light · ${amountText}`
    };
  }
  if (precipMm < 7.6) {
    return {
      label: "Moderate rain",
      amountText,
      shortText: `Moderate · ${amountText}`
    };
  }
  return {
    label: "Heavy rain",
    amountText,
    shortText: `Heavy · ${amountText}`
  };
}

// 4. Open-Meteo hourly forecast with official NWS alerts in parallel.
async function fetchLiveWeatherForLocation(lat, lon) {
  const requestId = ++weatherRequestId;
  const next = {
    loading: true, error: null, hours: [], sunByDate: {},
    source: `Loading forecast (${Number(lat).toFixed(4)}, ${Number(lon).toFixed(4)})`,
    retrievedAt: "Fetching live forecast...",
    alertStatus: "checking", alertHeadline: "Checking official NWS alerts..."
  };
  weatherState = next;
  updateAllViews();
  const publish = () => {
    if (requestId === weatherRequestId) updateAllViews();
  };
  const request = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(15000) });

  const roundedLat = Number(lat).toFixed(4);
  const roundedLon = Number(lon).toFixed(4);
  const nowStr = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${roundedLat}&longitude=${roundedLon}&hourly=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_direction_10m&daily=sunrise,sunset&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=3`;
  const alertsUrl = `https://api.weather.gov/alerts/active?point=${roundedLat},${roundedLon}`;

  const [omSettled, alertsSettled] = await Promise.allSettled([
    request(omUrl),
    request(alertsUrl, { headers: { Accept: "application/geo+json" } })
  ]);

  // A failed lookup cannot establish absence of warnings or jurisdiction.
  if (alertsSettled.status === "fulfilled") {
    if (alertsSettled.value.ok) {
      try {
        const alertsData = await alertsSettled.value.json();
        const features = alertsData.features;
        if (!Array.isArray(features)) throw new Error("Invalid alerts response");
        if (features.length > 0) {
          next.alertStatus = "active";
          next.alertHeadline = features
            .map((f) => f.properties?.headline || f.properties?.event)
            .filter(Boolean)
            .join(" · ") || "Active official NWS alert. Check weather.gov for details.";
        } else {
          next.alertStatus = "clear";
          next.alertHeadline = "No active NWS alerts for this location.";
        }
      } catch {
        next.alertStatus = "failed";
        next.alertHeadline = "Alerts check unavailable. Do not read this as an absence of alerts.";
      }
    } else if (alertsSettled.value.status === 400 || alertsSettled.value.status === 404) {
      next.alertStatus = "unsupported";
      next.alertHeadline = "NWS alert coverage unavailable. Check the local weather authority; warnings have not been ruled out.";
    } else {
      next.alertStatus = "failed";
      next.alertHeadline = "Alerts check unavailable. Do not read this as an absence of alerts.";
    }
  } else {
    next.alertStatus = "failed";
    next.alertHeadline = "Alerts check unavailable. Do not read this as an absence of alerts.";
  }

  // Primary: Open-Meteo local high-resolution hourly forecast
  if (omSettled.status === "fulfilled" && omSettled.value.ok) {
    try {
      const omData = await omSettled.value.json();
      const times = omData.hourly?.time;
      if (!Array.isArray(times) || !times.length) throw new Error("Empty hourly forecast");

      const sunByDate = {};
      const dailyDates = omData.daily?.time || [];
      const sunrises = omData.daily?.sunrise || [];
      const sunsets = omData.daily?.sunset || [];
      dailyDates.forEach((dStr, i) => {
        sunByDate[dStr] = {
          sunriseISO: sunrises[i] || null,
          sunsetISO: sunsets[i] || null,   
          sunrise: formatSunTimeISO(sunrises[i]),
          sunset: formatSunTimeISO(sunsets[i])
        };
      });
      next.sunByDate = sunByDate;

      next.hours = times.map((t, idx) => {
        const [datePart, timePart] = t.split("T");
        const hour24 = parseInt(timePart.split(":")[0], 10);
        const windMph = numberOrNull(omData.hourly.wind_speed_10m?.[idx]);
        const windDir = degreesToCardinal(omData.hourly.wind_direction_10m?.[idx]);

        return {
          timeISO: t,
          dateStr: datePart,
          hour24,
          tempF: numberOrNull(omData.hourly.temperature_2m?.[idx]),
          feelsLikeF: numberOrNull(omData.hourly.apparent_temperature?.[idx]),
          rain: numberOrNull(omData.hourly.precipitation_probability?.[idx]),
          precipMm: numberOrNull(omData.hourly.precipitation?.[idx]),
          windSpeedMph: windMph,
          windSpeedLabel: windMph === null ? "Unavailable" : `${Math.round(windMph)} mph`,
          windDir,
          shortForecast: wmoCodeToText(omData.hourly.weather_code?.[idx]),
          humidity: numberOrNull(omData.hourly.relative_humidity_2m?.[idx])
        };
      });

      next.loading = false;
      next.source = `Open-Meteo Hourly (${roundedLat}, ${roundedLon})`;
      next.retrievedAt = `Updated ${nowStr}`;
      publish();
      return;
    } catch (err) {
      console.warn("Error parsing Open-Meteo data, trying NWS backup:", err);
    }
  }

  // Backup fallback: NWS hourly forecast if Open-Meteo is unreachable
  try {
    const pointRes = await request(`https://api.weather.gov/points/${roundedLat},${roundedLon}`, {
      headers: { Accept: "application/geo+json" }
    });
    if (!pointRes.ok) throw new Error("NWS point lookup failed");
    const pointData = await pointRes.json();
    const hourlyRes = await request(pointData.properties.forecastHourly, {
      headers: { Accept: "application/geo+json" }
    });
    if (!hourlyRes.ok) throw new Error("NWS hourly fetch failed");
    const hourlyData = await hourlyRes.json();
    const periods = hourlyData.properties?.periods;
    if (!Array.isArray(periods) || !periods.length) throw new Error("Empty NWS hourly forecast");

    next.hours = periods.slice(0, 72).map((p) => {
      // Keep the forecast location's wall date/hour, not the browser's timezone.
      const [datePart, timePart] = p.startTime.split("T");
      const speeds = String(p.windSpeed || "").match(/\d+(?:\.\d+)?/g);
      const windMph = speeds ? Math.max(...speeds.map(Number)) : /^calm$/i.test(p.windSpeed) ? 0 : null;
      const temp = numberOrNull(p.temperature);

      return {
        timeISO: p.startTime,
        dateStr: datePart,
        hour24: Number(timePart.slice(0, 2)),
        tempF: temp === null ? null : p.temperatureUnit === "C" ? (temp * 9) / 5 + 32 : temp,
        rain: numberOrNull(p.probabilityOfPrecipitation?.value),
        precipMm: null,
        windSpeedMph: windMph,
        windSpeedLabel: p.windSpeed || "Unavailable",
        windDir: p.windDirection || "",
        shortForecast: p.shortForecast || "Conditions unavailable",
        humidity: numberOrNull(p.relativeHumidity?.value)
      };
    });

    next.loading = false;
    next.source = `NWS Backup (${roundedLat}, ${roundedLon})`;
    next.retrievedAt = `NWS · updated ${nowStr}`;
    publish();
  } catch {
    next.loading = false;
    next.source = `Forecast unavailable (${roundedLat}, ${roundedLon})`;
    next.error = "Unable to reach live weather service. Check your internet connection and refresh.";
    next.retrievedAt = `Offline · failed at ${nowStr}`;
    publish();
  }
}

// 5. Match Selected Date & Hour to Live Forecast
function getHourData(targetHour24, targetDateStr) {
  const dateStr = targetDateStr || document.getElementById("run-date-input")?.value || getDefaultDateString();
  return weatherState.hours.find((h) => h.dateStr === dateStr && h.hour24 === targetHour24) || {
    available: false, tempF: null, feelsLikeF: null, rain: null, precipMm: null,
    windSpeedMph: null, windSpeedLabel: "Unavailable", windDir: "",
    shortForecast: weatherState.loading ? "Loading forecast..." : "Forecast unavailable",
    humidity: null
  };
}

// Calendar arithmetic deliberately uses UTC only as a wall-clock calculator.
// Forecast timestamps and planning inputs are in the selected location's local time.
function dateAtOffset(dateStr, minutes) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  date.setUTCMinutes(minutes);
  return date.toISOString().slice(0, 10);
}

function getRunWindow(startMins, duration, dateStr) {
  const hours = [];
  for (let minute = Math.floor(startMins / 60) * 60; minute < startMins + duration; minute += 60) {
    hours.push(getHourData(((minute / 60) % 24 + 24) % 24, dateAtOffset(dateStr, minute)));
  }
  return hours;
}

function evaluateRunWindow(startMins, duration, dateStr) {
  const hours = getRunWindow(startMins, duration, dateStr);
  const complete = hours.length > 0 && hours.every(h => Number.isFinite(h.tempF) && Number.isFinite(h.rain) &&
    Number.isFinite(h.precipMm) && Number.isFinite(h.windSpeedMph) && !/unavailable/i.test(h.shortForecast));
  const rank = { clear: 0, caution: 1, danger: 2, "neutral-banner": -1 };
  const worst = hours.map(classifyWindowCondition).sort((a,b) => rank[b.level] - rank[a.level])[0];
  let status = worst || classifyWindowCondition(null);
  const values = key => hours.map(h => h[key]).filter(Number.isFinite);
  const temps = values("tempF");
  const rains = values("rain");
  const winds = values("windSpeedMph");
  const amounts = values("precipMm");
  const precipitation = amounts.length ? formatPrecipIntensity(Math.max(...amounts), rains.length ? Math.max(...rains) : null).shortText : "Amount unavailable";
  const summary = temps.length ? `Across the run: ${formatTemp(Math.min(...temps))} to ${formatTemp(Math.max(...temps))}; highest rain chance ${rains.length ? percent(Math.max(...rains)) : "unavailable"}; heaviest precipitation: ${precipitation}; strongest wind ${winds.length ? Math.round(Math.max(...winds)) + " mph" : "unavailable"}.` : "Forecast unavailable for the planned run.";
  if (!complete) {
    const partial = hours.some(h => Number.isFinite(h.tempF));
    const hazard = status.level === "danger" ? ` Known conditions: ${status.desc}` : "";
    status = { level: status.level === "danger" ? "danger" : "neutral-banner", badgeClass: "caution-pill",
      badgeText: partial ? "Partial data" : "Unavailable", title: partial ? "Partial forecast - check conditions" : "Forecast unavailable",
      desc: `Required hourly weather is missing. A good window cannot be confirmed.${hazard}` };
  }
  const alerts = weatherState.alertStatus === "active" ? " Official NWS alerts are active; review them before heading out."
    : weatherState.alertStatus !== "clear" ? " Official alerts are not verified; check the weather authority." : "";
  if (status.level === "clear" && weatherState.alertStatus !== "clear") {
    status = { ...status, level: "caution", badgeClass: "caution-pill", badgeText: "Use caution", title: "Check official alerts before running" };
  }
  return { ...status, complete, hours, desc: `${summary} ${status.desc}${alerts} Castward guidance is not a route-safety assessment.` };
}

function classifyWindowCondition(hourObj) {
  if (!hourObj || hourObj.available === false) {
    return {
      level: "neutral-banner",
      badgeClass: "caution-pill",
      badgeText: "Unavailable",
      title: "Not enough information",
      desc: weatherState.error || "Waiting for live forecast data."
    };
  }

  const forecastLower = hourObj.shortForecast.toLowerCase();
  const precipInfo = formatPrecipIntensity(hourObj.precipMm, hourObj.rain);

  // Evaluate only the actual conditions during the selected run window
  if (
    forecastLower.includes("thunder") ||
    forecastLower.includes("severe") ||
    hourObj.rain >= 60 ||
    (hourObj.precipMm ?? 0) >= 5.0 ||
    hourObj.windSpeedMph >= 25 ||
    (Number.isFinite(hourObj.tempF) && (hourObj.tempF >= 95 || hourObj.tempF <= 10)) ||
    /freezing|ice|hail/.test(forecastLower)
  ) {
    return {
      level: "danger",
      badgeClass: "danger-pill",
      badgeText: "Reconsider",
      title: "Reconsider",
      desc: `${hourObj.shortForecast} (${formatTemp(hourObj.tempF)}, ${percent(hourObj.rain)} chance · ${precipInfo.shortText}, wind ${hourObj.windSpeedLabel}).`
    };
  }

  if (
    forecastLower.includes("shower") ||
    forecastLower.includes("rain") ||
    forecastLower.includes("drizzle") ||
    forecastLower.includes("snow") ||
    forecastLower.includes("fog") ||
    hourObj.rain >= 20 ||
    hourObj.windSpeedMph >= 16 ||
    (Number.isFinite(hourObj.tempF) && (hourObj.tempF >= 80 || hourObj.tempF <= 32))
  ) {
    return {
      level: "caution",
      badgeClass: "caution-pill",
      badgeText: "Use caution",
      title: "Use caution",
      desc: `${hourObj.shortForecast} (${formatTemp(hourObj.tempF)}, ${percent(hourObj.rain)} chance · ${precipInfo.shortText}). Wind ${hourObj.windSpeedLabel}.`
    };
  }

  return {
    level: "clear",
    badgeClass: "clear-pill",
    badgeText: "Good window",
    title: "Good window to run",
    desc: `${hourObj.shortForecast} (${formatTemp(hourObj.tempF)}, ${percent(hourObj.rain)} rain chance · ${precipInfo.shortText}).`
  };
}


// 6. Update All UI Screens with Live Data
function updateLocationAndDateLabels() {
  const dateInputEl = document.getElementById("run-date-input");
  const dateLabel = formatDateLabel(dateInputEl?.value);

  document.querySelectorAll(".current-location").forEach((el) => {
    el.textContent = appState.location.name;
  });

  document.querySelectorAll(".current-date").forEach((el) => {
    el.textContent = dateLabel;
  });

  const tsEl = document.getElementById("nws-timestamp");
  if (tsEl) tsEl.textContent = weatherState.retrievedAt;

  const sourceLabel = document.getElementById("hourly-source-label");
  if (sourceLabel) sourceLabel.textContent = weatherState.source;

  const prefSource = document.getElementById("pref-weather-source");
  const prefDetails = document.getElementById("pref-weather-details");
  if (prefSource) {
    prefSource.textContent = `${appState.location.name} · ${weatherState.source}`;
  }
  if (prefDetails) {
    prefDetails.textContent = `Coordinates: ${Number(appState.location.lat).toFixed(4)}, ${Number(
      appState.location.lon
    ).toFixed(4)} · ${weatherState.retrievedAt}`;
  }
}

function updateRunCalculations() {
  updateLocationAndDateLabels();
  document.querySelectorAll("[data-unit]").forEach(btn => btn.classList.toggle("active", btn.dataset.unit === appState.units));
  document.querySelectorAll("#annotation-tags .tag-pill").forEach(btn => btn.classList.toggle("active", btn.dataset.tag === appState.selectedFeelingTag));

  const plan = readRunPlan();
  const validationMessage = document.getElementById("plan-validation-message");
  validationMessage.textContent = Object.values(plan.errors).join(" ");
  validationMessage.hidden = plan.valid;
  for (const id of ["run-date-input", "start-time-input", "duration-input", "home-by-input"]) {
    document.getElementById(id).setAttribute("aria-invalid", String(Boolean(plan.errors[id])));
  }
  if (!plan.valid) {
    renderInvalidPlan(plan);
    return;
  }
  const { startMins, dateStr, homeByMins, duration: durationInput } = plan;
  const finishMins = startMins + durationInput;

  const formattedStart = formatMinutesTo12Hr(startMins);
  const formattedFinish = formatMinutesTo12Hr(finishMins) + (finishMins >= 1440 ? " (next day)" : "");
  const summaryText = `${formattedStart.replace(/ [ap]\.m\./, "")}–${formattedFinish} · ${durationInput} min`;

  document.getElementById("expected-finish").textContent = formattedFinish;
  document.getElementById("window-summary-time").textContent = summaryText;
  document.getElementById("forecast-summary-time").textContent = summaryText;

  const clothingTimeEl = document.getElementById("clothing-time-label");
  if (clothingTimeEl) clothingTimeEl.textContent = `${formattedStart} start`;

  const windowHomeByEl = document.getElementById("window-home-by");
  if (windowHomeByEl) {
    windowHomeByEl.textContent = homeByMins !== null ? formatMinutesTo12Hr(homeByMins) : "Flexible";
  }

  const lateBox = document.getElementById("late-return-box");
  const lateText = document.getElementById("late-return-text");
  const planReturnStatus = document.getElementById("plan-return-status");
  const primaryBtn = document.getElementById("window-primary-btn");
  const secondaryBtn = document.getElementById("window-secondary-btn");

  if (homeByMins !== null && finishMins > homeByMins) {
    const lateBy = finishMins - homeByMins;
    const formattedHomeBy = formatMinutesTo12Hr(homeByMins);

    lateBox.classList.remove("hidden");
    lateText.textContent = `This run ends ${lateBy} minute${lateBy === 1 ? "" : "s"} after ${formattedHomeBy}.`;

    if (planReturnStatus) {
      planReturnStatus.textContent = `⚠️ Ends ${lateBy} min after your ${formattedHomeBy} return target.`;
      planReturnStatus.style.color = "#855213";
    }

    primaryBtn.textContent = "Edit start or duration";
    primaryBtn.dataset.target = "screen-plan";
    secondaryBtn.textContent = "Compare times";
    secondaryBtn.dataset.target = "screen-compare";
  } else {
    lateBox.classList.add("hidden");

    if (planReturnStatus) {
      planReturnStatus.textContent = "Run time only. Allow extra time for travel, changing and showering.";
      planReturnStatus.style.color = "#5c645d";
    }

    primaryBtn.textContent = "Compare times";
    primaryBtn.dataset.target = "screen-compare";
    secondaryBtn.textContent = "Indoor option";
    secondaryBtn.dataset.target = "screen-indoor";
  }

  const startHour24 = Math.floor(startMins / 60);
  renderWeatherForHour(startHour24, dateStr);
  renderHourlyForecastCards(startHour24, dateStr);
  renderCompareScreen(startMins, durationInput, homeByMins, dateStr);
  updateClothingRecommendations(startHour24, dateStr);
  updateSavedClothingSummary();
  updateRunActionState();
}

function renderWeatherForHour(targetHour24, dateStr) {
  const h = getHourData(targetHour24, dateStr);
  const precipInfo = formatPrecipIntensity(h.precipMm, h.rain);

  const previewEl = document.getElementById("home-weather-preview");
  if (previewEl) {
    previewEl.textContent =
      h.tempF !== null
        ? `At planned start: ${formatTemp(h.tempF)} · ${h.shortForecast} (${percent(h.rain)} · ${precipInfo.shortText})`
        : weatherState.error || (weatherState.loading ? "Loading forecast..." : "Forecast unavailable for the selected date/hour.");
  }

  document.getElementById("win-temp").textContent = formatTemp(h.tempF);
  document.getElementById("win-rain").textContent = `${percent(h.rain)} (${precipInfo.label})`;
  document.getElementById("win-wind").textContent = h.windSpeedLabel;

  document.getElementById("temp-value").textContent = formatTemp(h.tempF);
  document.getElementById("rain-value").textContent = `${percent(h.rain)} · ${precipInfo.amountText}`;
  document.getElementById("wind-value").textContent = `${h.windSpeedLabel} ${h.windDir}`.trim();

  const feelsLikeText = `Feels like ${formatTemp(h.feelsLikeF)}`;
  const winFeelsEl = document.getElementById("win-feels-like");
  const forecastFeelsEl = document.getElementById("temp-feels-like");

  if (winFeelsEl) winFeelsEl.textContent = feelsLikeText;
  if (forecastFeelsEl) forecastFeelsEl.textContent = feelsLikeText;

  const sunInfo = weatherState.sunByDate?.[dateStr] || {};
  const sunriseVal = sunInfo.sunrise || "--";
  const sunsetVal = sunInfo.sunset || "--";

  ["win-sunrise", "forecast-sunrise"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = sunriseVal;
  });

  ["win-sunset", "forecast-sunset"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = sunsetVal;
  });

  const windowCard = document.getElementById("window-status-card");
  const windowTitle = document.getElementById("window-status-title");
  const windowDesc = document.getElementById("window-status-desc");

  const alertBox = document.getElementById("alert-box");
  const alertTitle = document.getElementById("alert-title");
  const alertDesc = document.getElementById("alert-desc");

  windowCard.classList.remove("danger", "caution", "clear", "neutral-banner");
  alertBox.classList.remove("danger", "caution", "clear", "neutral-banner");

  document.querySelectorAll(".official-alert-text").forEach((el) => {
    el.textContent = weatherState.alertHeadline;
  });

  const start = parseTimeToMinutes(document.getElementById("start-time-input").value);
  const duration = Number(document.getElementById("duration-input").value) || 30;
  const status = evaluateRunWindow(start, duration, dateStr);
  windowCard.classList.add(status.level);
  alertBox.classList.add(status.level);
  windowTitle.textContent = status.title;
  windowDesc.textContent = status.desc;
  alertTitle.textContent = "Castward recommendation: " + status.title;
  alertDesc.textContent = status.desc;

}

// 7. Dynamic Compare Start Times Screen
function formatCompareDeadlineText(finishMins, homeByMins) { 
  if (homeByMins !== null) { 
    const diff = homeByMins - finishMins; 
    const formattedHomeBy = formatMinutesTo12Hr(homeByMins); 
    if (diff === 0) { 
      return `✓ On time for Home by ${formattedHomeBy} (excludes travel, changing & showering)`; 
    } 
    if (diff > 0) { 
      return `✓ Finishes ${diff} min before Home by ${formattedHomeBy} (excludes travel, changing & showering)`; 
    } 
    return `! Ends ${Math.abs(diff)} min after Home by ${formattedHomeBy}`; 
  } 
  return `Finishes at ${formatMinutesTo12Hr(finishMins)}${finishMins >= 1440 ? " (next day)" : ""} · Flexible return`; 
} 

function applyComparedSlot(timeStr, dateStr, goToWindow = true) { 
  if (!timeStr || !dateStr) return; 
  document.getElementById("start-time-input").value = timeStr; 
  document.getElementById("run-date-input").value = dateStr; 
  updateRunCalculations(); 
  if (goToWindow) showScreen("screen-window"); 
} 

function nudgePlannedStart(deltaMins) { 
  const plan = readRunPlan(); 
  if (!plan.valid) return; 
  const shiftedMins = plan.startMins + deltaMins; 
  const shiftedDate = dateAtOffset(plan.dateStr, shiftedMins); 
  const shiftedTime = formatMinutesTo24HrInput(shiftedMins); 
  applyComparedSlot(shiftedTime, shiftedDate, false); 
} 

function renderCompareScreen(startMins, durationInput, homeByMins, dateStr) {
  const slots = [ 
    { index: 1, label: "Planned", start: startMins }, 
    { index: 2, label: "+1 hr", start: startMins + 60 }, 
    { index: 3, label: "+2 hr", start: startMins + 120 } 
  ].map((s) => { 
    const slotDate = dateAtOffset(dateStr, s.start); 
    const normStart = ((s.start % 1440) + 1440) % 1440; 
    const end = s.start + durationInput; 
    const startFormatted = formatMinutesTo12Hr(s.start); 
    const endFormatted = formatMinutesTo12Hr(end); 
    const rangeText = `${startFormatted.replace(/ [ap]\.m\./, "")}-${endFormatted}${end >= 1440 ? " (next day)" : ""}`; 
    const cond = evaluateRunWindow(normStart, durationInput, slotDate); 
    const block = findOverlappingTimeBlock(slotDate, normStart, durationInput); 
    const missesHomeBy = homeByMins !== null && end > homeByMins; 
    return { 
      ...s, 
      slotDate, 
      normStart, 
      end, 
      startFormatted, 
      rangeText, 
      cond, 
      block, 
      missesHomeBy 
    }; 
  }); 

  comparedSlots = { 
    slot1Time: formatMinutesTo24HrInput(slots[0].start), 
    slot2Time: formatMinutesTo24HrInput(slots[1].start), 
    slot3Time: formatMinutesTo24HrInput(slots[2].start), 
    slot1Date: slots[0].slotDate, 
    slot2Date: slots[1].slotDate, 
    slot3Date: slots[2].slotDate 
  }; 

  document.getElementById("compare-duration-label").textContent = `${durationInput} minutes`;
  document.getElementById("compare-homeby-label").textContent =
    homeByMins !== null ? formatMinutesTo12Hr(homeByMins) : "flexible";

  slots.forEach((slot) => { 
    const card = document.getElementById(`compare-card-${slot.index}`); 
    const badge = document.getElementById(`compare-badge-${slot.index}`); 
    const titleEl = document.getElementById(`compare-slot${slot.index}-title`); 
    const descEl = document.getElementById(`compare-slot${slot.index}-desc`); 
    const deadEl = document.getElementById(`compare-slot${slot.index}-deadline`); 
    if (!card || !badge || !titleEl || !descEl || !deadEl) return; 

    card.className = slot.block ? "alert-box blocked-slot" : `alert-box ${slot.cond.level}`; 
    badge.className = slot.block ? "pill-badge blocked-pill" : `pill-badge ${slot.cond.badgeClass}`; 
    badge.textContent = slot.block 
      ? `Unavailable · Time block: ${slot.block.label}` 
      : `${slot.label} · ${slot.cond.badgeText}`; 
    titleEl.textContent = slot.rangeText; 
    descEl.textContent = slot.block 
      ? `Unavailable during "${slot.block.label}" (${formatMinutesTo12Hr(slot.block.startMins)}-${formatMinutesTo12Hr(slot.block.endMins)}). Weather: ${slot.cond.desc}` 
      : slot.cond.desc; 
    deadEl.textContent = formatCompareDeadlineText(slot.end, homeByMins); 
  }); 

  // Dynamic Tradeoff Summary & Buttons
  const tradeoffEl = document.getElementById("compare-tradeoff-text");
  if (tradeoffEl) {
    const [s1, s2, s3] = slots; 
    const statusLabel = (s) => (s.block ? `blocked by "${s.block.label}"` : s.cond.badgeText.toLowerCase()); 
    const warnings = [s2, s3] 
      .filter((s) => s.block || s.missesHomeBy) 
      .map((s) => { 
        const issues = []; 
        if (s.block) issues.push(`hits "${s.block.label}"`); 
        if (s.missesHomeBy) issues.push(`ends ${s.end - homeByMins} min after Home by`); 
        return `${s.label} (${s.startFormatted}) ${issues.join(" and ")}`; 
      }); 
    const warningNote = warnings.length ? ` Note: ${warnings.join("; ")}.` : ""; 
    tradeoffEl.textContent = `Planned (${s1.startFormatted}): ${statusLabel(s1)}. +1 hr (${s2.startFormatted}): ${statusLabel(s2)}. +2 hr (${s3.startFormatted}): ${statusLabel(s3)}.${warningNote}`; 
  }

  const btn1 = document.getElementById("btn-use-slot1");
  const btn2 = document.getElementById("btn-use-slot2");
  const btn3 = document.getElementById("btn-use-slot3"); 
  if (btn1) btn1.textContent = `Use ${slots[0].startFormatted}`; 
  if (btn2) btn2.textContent = `Use ${slots[1].startFormatted}`; 
  if (btn3) btn3.textContent = `Use ${slots[2].startFormatted}`; 

  const dateLabel = formatDateLabel(dateStr);
  const indoorWin = document.getElementById("indoor-saved-window");
  const indoorMeta = document.getElementById("indoor-saved-meta");
  if (indoorWin) indoorWin.textContent = `${dateLabel} · ${slots[0].rangeText}`; 
  if (indoorMeta) {
    indoorMeta.textContent = `${durationInput} minutes indoors · Finish: ${formatMinutesTo12Hr(slots[0].end)} (${ 
      homeByMins !== null ? `Home by ${formatMinutesTo12Hr(homeByMins)} preserved` : "Flexible return"
    })`;
  }
}

document.getElementById("btn-use-slot1")?.addEventListener("click", () => {
  applyComparedSlot(comparedSlots.slot1Time, comparedSlots.slot1Date, true); 
});

document.getElementById("btn-use-slot2")?.addEventListener("click", () => {
  applyComparedSlot(comparedSlots.slot2Time, comparedSlots.slot2Date, true); 
});

document.getElementById("btn-use-slot3")?.addEventListener("click", () => { 
  applyComparedSlot(comparedSlots.slot3Time, comparedSlots.slot3Date, true); 
}); 

document.getElementById("btn-nudge-back-30")?.addEventListener("click", () => { 
  nudgePlannedStart(-30); 
}); 

document.getElementById("btn-nudge-fwd-30")?.addEventListener("click", () => { 
  nudgePlannedStart(30); 
}); 

function getHourFromISO(isoStr) {
  if (!isoStr || typeof isoStr !== "string" || !isoStr.includes("T")) return null; 
  const hh = parseInt(isoStr.split("T")[1].split(":")[0], 10); 
  return Number.isFinite(hh) ? hh : null;
} 

// 8. Render 24-Hour Scrollable Cards on Hourly Forecast Screen
function renderHourlyForecastCards(startHour24, dateStr) {
  const grid = document.getElementById("hourly-cards-grid");
  if (!grid) return;

  const sunInfo = weatherState.sunByDate?.[dateStr] || {};
  const hourlySunriseEl = document.getElementById("hourly-sunrise");
  const hourlySunsetEl = document.getElementById("hourly-sunset");
  if (hourlySunriseEl) hourlySunriseEl.textContent = sunInfo.sunrise || "--";
  if (hourlySunsetEl) hourlySunsetEl.textContent = sunInfo.sunset || "--";

  const cardsHtml = Array.from({ length: 24 }, (_, offset) => offset)
    .map((offset) => {
      const slotDateStr = dateAtOffset(dateStr, (startHour24 + offset) * 60);
      const hour24 = (startHour24 + offset) % 24;
      const slotSun = weatherState.sunByDate?.[slotDateStr] || {};
      const isSunriseHour = getHourFromISO(slotSun.sunriseISO) === hour24;
      const isSunsetHour = getHourFromISO(slotSun.sunsetISO) === hour24;
      const sunEvents = [];
      if (isSunriseHour && slotSun.sunrise) sunEvents.push(`Sunrise: ${slotSun.sunrise}`);
      if (isSunsetHour && slotSun.sunset) sunEvents.push(`Sunset: ${slotSun.sunset}`);
      const sunBadgeHtml = sunEvents.length
        ? `<span class="hour-sun">${sunEvents.join(" · ")}</span>`
        : "";
      const timeLabel = `${formatDateLabel(slotDateStr)} ${formatMinutesTo12Hr(hour24 * 60)}`;
      const h = getHourData(hour24, slotDateStr);
      const precipInfo = formatPrecipIntensity(h.precipMm, h.rain);
      const fLower = h.shortForecast.toLowerCase();
      const icon = h.available === false || fLower.includes("unavailable") ? "?" : fLower.includes("thunder")
        ? "⛈️"
        : h.rain >= 25 || fLower.includes("rain") || fLower.includes("shower")
        ? "🌧️"
        : fLower.includes("clear") || fLower.includes("sunny")
        ? "☀️"
        : "⛅";
      const activeClass = offset === 0 ? " active-start-hour" : "";

      const matchedBlock = getMatchingTimeBlockAtMinute(slotDateStr, hour24 * 60); 
      const blockedClass = matchedBlock ? " is-blocked" : ""; 
      const timeBlockTagHtml = matchedBlock 
        ? `<span class="timeblock-pill">Time block: ${matchedBlock.label}</span>` 
        : ""; 

      return `
      <div class="hour-card${activeClass}${blockedClass}">
        <strong class="hour-time">${timeLabel}</strong>
        <span class="hour-icon">${icon}</span>
        <strong class="hour-main">${formatTemp(h.tempF)} · rain ${percent(h.rain)}</strong>
        <span class="hour-feels-like">Feels like ${formatTemp(h.feelsLikeF)}</span>
        <span class="precip-pill">${precipInfo.shortText}</span>
        ${timeBlockTagHtml}
        <p class="hour-desc">${h.windSpeedLabel} ${h.windDir} · ${h.shortForecast}</p>
        <span class="hour-humidity">Humidity: ${percent(h.humidity)}</span>
        ${sunBadgeHtml}
      </div>
    `;
    })
    .join("");

  grid.innerHTML = cardsHtml;
}

// 9. Dynamic Weather-Aware Clothing Logic
let lastClothingContext = { rawTempF: null, effectiveTempF: null };

function updateCastyClothingPreview() {
  const svg = document.getElementById("casty-clothing-svg");
  if (!svg) return;

  const { rawTempF, effectiveTempF } = lastClothingContext;
  const hasTemp = Number.isFinite(rawTempF) && Number.isFinite(effectiveTempF);

  const hasBase = Boolean(document.getElementById("gear-base")?.checked);
  const hasLayer = Boolean(document.getElementById("gear-layer")?.checked);
  const hasShell = Boolean(document.getElementById("gear-shell")?.checked);
  const hasAcc = Boolean(document.getElementById("gear-acc")?.checked);

  const baseVariant = !hasTemp
    ? "long"
    : effectiveTempF < 40
    ? "thermal"
    : effectiveTempF < 55
    ? "long"
    : effectiveTempF < 68
    ? "short"
    : "singlet";

  const layerVariant = !hasTemp
    ? "vest"
    : effectiveTempF < 40
    ? "fleece"
    : effectiveTempF < 55
    ? "vest"
    : "light";

  const accVariant = hasTemp && rawTempF < 45 ? "cold" : "warm";

  const toggle = (id, show) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", !show);
  };

  // Base layer & thermal tights
  toggle("casty-base-singlet", hasBase && baseVariant === "singlet");
  toggle("casty-base-short", hasBase && baseVariant === "short");
  toggle("casty-base-long", hasBase && baseVariant === "long");
  toggle("casty-base-thermal", hasBase && baseVariant === "thermal");
  toggle("casty-tights", hasBase && baseVariant === "thermal");

  // Mid-layer
  toggle("casty-layer-fleece", hasLayer && layerVariant === "fleece");
  toggle("casty-layer-vest", hasLayer && layerVariant === "vest");
  toggle("casty-layer-light", hasLayer && layerVariant === "light");

  // Outer shell + back hood
  toggle("casty-gear-shell", hasShell);
  toggle("casty-shell-hood", hasShell);

  // Accessories (cold: headband + gloves + sash | warm: cap + sunglasses + armband)
  toggle("casty-acc-cold", hasAcc && accVariant === "cold");
  toggle("casty-acc-warm", hasAcc && accVariant === "warm");

  // Update caption & equipped item pills
  const selectedItems = [
    { checked: hasBase, label: document.getElementById("gear-base-title")?.textContent || "Base layer" },
    { checked: hasLayer, label: document.getElementById("gear-layer-title")?.textContent || "Mid-layer" },
    { checked: hasShell, label: document.getElementById("gear-shell-title")?.textContent || "Outer shell" },
    { checked: hasAcc, label: document.getElementById("gear-acc-title")?.textContent || "Accessories" }
  ].filter((item) => item.checked);

  const titleEl = document.getElementById("casty-outfit-title");
  const statusEl = document.getElementById("casty-outfit-status");
  const badgesEl = document.getElementById("casty-outfit-badges");

  if (titleEl) {
    titleEl.textContent =
      selectedItems.length === 0
        ? "Casty needs an outfit"
        : `Casty is wearing ${selectedItems.length} selected ${selectedItems.length === 1 ? "item" : "items"}`;
  }

  if (statusEl) {
    statusEl.textContent =
      selectedItems.length === 0
        ? "Check any items above to see Casty dressed for your run."
        : hasTemp
        ? `Dressed for ${formatTemp(rawTempF)} (${appState.activity === "run-walk" ? "run-walk" : "running"}, ${appState.clothingPref} warmth).`
        : "Showing your manually selected running layers.";
  }

  if (badgesEl) {
    badgesEl.replaceChildren(
      ...(selectedItems.length
        ? selectedItems.map((item) => textElement("span", "casty-gear-pill", `✓ ${item.label}`))
        : [textElement("span", "casty-gear-pill empty", "No items selected")])
    );
  }
}

function updateClothingRecommendations(targetHour24, dateStr) {
  const startMins = parseTimeToMinutes(document.getElementById("start-time-input")?.value || "06:30");
  const hour24 = targetHour24 !== undefined ? targetHour24 : Math.floor(startMins / 60);
  const h = getHourData(hour24, dateStr);
  const precipInfo = formatPrecipIntensity(h.precipMm, h.rain);

  const act = appState.activity;
  const pref = appState.clothingPref;

  document.querySelectorAll("[data-activity]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.activity === act);
  });
  document.querySelectorAll("[data-pref]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.pref === pref);
  });

  const weatherLabel = document.getElementById("clothing-weather-label");
  if (weatherLabel) {
    weatherLabel.textContent =
      h.tempF !== null
        ? `At start: ${formatTemp(h.tempF)}, ${percent(h.rain)} rain (${precipInfo.label}), ${h.windSpeedLabel} wind`
        : "Forecast unavailable";
  }

  const rawTempF = h.tempF;
  const prefOffset = pref === "warmer" ? -8 : pref === "cooler" ? 8 : 0;
  const actOffset = act === "run-walk" ? -4 : 0;
  const effectiveTempF = rawTempF + prefOffset + actOffset;

  const baseTitle = document.getElementById("gear-base-title");
  const baseDesc = document.getElementById("gear-base-desc");
  const layerTitle = document.getElementById("gear-layer-title");
  const layerDesc = document.getElementById("gear-layer-desc");
  const shellTitle = document.getElementById("gear-shell-title");
  const shellDesc = document.getElementById("gear-shell-desc");
  const accTitle = document.getElementById("gear-acc-title");
  const accDesc = document.getElementById("gear-acc-desc");
  const reasonEl = document.getElementById("clothing-reason-text");

  if (!Number.isFinite(rawTempF)) {
    for (const name of ["base", "layer", "shell", "acc"]) {
      document.getElementById(`gear-${name}-title`).textContent = { base: "Base layer", layer: "Removable layer", shell: "Outer shell", acc: "Accessories" }[name];
      document.getElementById(`gear-${name}-desc`).textContent = "Forecast unavailable. Choose manually after checking local conditions.";
      document.getElementById(`gear-${name}`).checked = appState.manualOverrides[`gear-${name}`] ?? false;
    }
    reasonEl.textContent = "Clothing recommendations unavailable without temperature data.";
    lastClothingContext = { rawTempF: null, effectiveTempF: null };
    updateCastyClothingPreview();
    return;
  }
  if (effectiveTempF < 40) {
    baseTitle.textContent = "Thermal long-sleeve base top & tights";
    baseDesc.textContent = `Insulated moisture-wicking base layer for ${formatTemp(rawTempF)} conditions.`;
    layerTitle.textContent = "Fleece or thermal mid-layer";
    layerDesc.textContent = "Retains core warmth in cold air; unzip slightly if climbing.";
  } else if (effectiveTempF < 55) {
    baseTitle.textContent = "Long-sleeve technical running top";
    baseDesc.textContent = `Comfortable coverage for ${formatTemp(rawTempF)} (${pref} warmth preference).`;
    layerTitle.textContent = "Lightweight removable zip vest or layer";
    layerDesc.textContent = "Keeps your core warm during warm-up and walk breaks.";
  } else if (effectiveTempF < 68) {
    baseTitle.textContent = "Breathable short-sleeve running top";
    baseDesc.textContent = `Light base layer suited for ${formatTemp(rawTempF)}.`;
    layerTitle.textContent = "Removable light layer";
    layerDesc.textContent = "Useful during walking intervals or breezy stretches; tie around waist once warm.";
  } else {
    baseTitle.textContent = "Light singlet or sleeveless breathable top";
    baseDesc.textContent = `Maximum ventilation for ${formatTemp(rawTempF)} and ${percent(h.humidity)} humidity.`;
    layerTitle.textContent = "Light warm-up layer (optional)";
    layerDesc.textContent = "Only needed before starting if standing in shade or wind.";
  }

  shellTitle.textContent = "Water/wind-resistant outer shell";
  shellDesc.textContent = `Current rain chance is ${percent(h.rain)} (${precipInfo.shortText}) with ${h.windSpeedLabel} wind (${percent(h.humidity)} humidity).`;

  accTitle.textContent =
    rawTempF < 45 ? "Gloves, headband & visibility gear" : "Brimmed cap, sunglasses & visibility gear";
  accDesc.textContent =
    rawTempF < 45
      ? "Light gloves protect hands in chilly wind; reflective trim for low light."
      : "Cap shields eyes from rain or sun glare; reflective accents for traffic.";

  if (act === "run-walk") {
    reasonEl.textContent = `At ${formatTemp(
      rawTempF
    )}, walking intervals reduce body heat compared to continuous running. Your "${pref}" preference adjusts base insulation while factoring in ${
      h.windSpeedLabel
    } winds.`;
  } else {
    reasonEl.textContent = `Continuous running at ${formatTemp(
      rawTempF
    )} generates steady body heat after 10 minutes. Dressed for "${pref}" comfort so you don't overheat mid-run.`;
  }

  const defaultLayer = effectiveTempF < 58 || (act === "run-walk" && effectiveTempF < 66);
  const defaultShell = (h.rain >= 30 && (h.precipMm ?? 0) >= 0.25) || h.rain >= 60 || h.windSpeedMph >= 18;
  const defaultAcc = rawTempF < 45 || h.rain >= 20 || h.windSpeedMph >= 15;

  const defaults = {
    "gear-base": true,
    "gear-layer": defaultLayer,
    "gear-shell": defaultShell,
    "gear-acc": defaultAcc
  };

  Object.entries(defaults).forEach(([id, defVal]) => {
    const cb = document.getElementById(id);
    if (cb && appState.manualOverrides[id] === undefined) {
      cb.checked = defVal;
    } else if (cb && appState.manualOverrides[id] !== undefined) {
      cb.checked = appState.manualOverrides[id];
    }
  });

  lastClothingContext = { rawTempF, effectiveTempF };
  updateCastyClothingPreview();
}

document.querySelectorAll("[data-activity]").forEach((btn) => {
  btn.addEventListener("click", () => {
    appState.activity = btn.dataset.activity;
    saveState();
    updateRunCalculations();
  });
});

document.querySelectorAll("[data-pref]").forEach((btn) => {
  btn.addEventListener("click", () => {
    appState.clothingPref = btn.dataset.pref;
    saveState();
    updateRunCalculations();
  });
});

["gear-base", "gear-layer", "gear-shell", "gear-acc"].forEach((id) => {
  const cb = document.getElementById(id);
  if (cb) {
    cb.addEventListener("change", () => {
      appState.manualOverrides[id] = cb.checked;
      saveState();
      updateSavedClothingSummary();
      updateCastyClothingPreview();
    });
  }
});

let resetClothingFeedbackTimer = null;
document.getElementById("btn-reset-clothing")?.addEventListener("click", () => {
  appState.manualOverrides = {};
  saveState();
  updateRunCalculations();

  const resetBtn = document.getElementById("btn-reset-clothing");
  if (resetBtn) {
    resetBtn.textContent = "Reset ✓";
    clearTimeout(resetClothingFeedbackTimer);
    resetClothingFeedbackTimer = setTimeout(() => {
      resetBtn.textContent = "Reset to recommended";
    }, 1400);
  }
});

function updateSavedClothingSummary() {
  const { valid, startMins, dateStr } = readRunPlan();
  const headerEl = document.getElementById("saved-plan-header");
  if (headerEl) {
    headerEl.textContent = valid ? `${appState.location.name} · ${formatDateLabel(dateStr)} · ${formatMinutesTo12Hr(
      startMins
    )} start` : "Check run details before saving a plan.";
  }

  const modeEl = document.getElementById("saved-plan-mode");
  if (modeEl) {
    const actLabel = appState.activity === "run-walk" ? "Run-walk" : "Running";
    const prefLabel = appState.clothingPref.charAt(0).toUpperCase() + appState.clothingPref.slice(1);
    modeEl.textContent = `Activity: ${actLabel} · Preference: ${prefLabel} · Outdoor clothing preparation`;
  }

  const listEl = document.getElementById("saved-gear-list");
  if (!listEl) return;

  const items = [
    { id: "gear-base", label: document.getElementById("gear-base-title")?.textContent || "Base layer" },
    { id: "gear-layer", label: document.getElementById("gear-layer-title")?.textContent || "Removable layer" },
    { id: "gear-shell", label: document.getElementById("gear-shell-title")?.textContent || "Outer shell" },
    { id: "gear-acc", label: document.getElementById("gear-acc-title")?.textContent || "Accessories" }
  ];

  const selected = items.filter((item) => document.getElementById(item.id)?.checked);
  listEl.innerHTML = selected.length
    ? selected.map((i) => `<li>✓ ${i.label}</li>`).join("")
    : "<li>No clothing items checked</li>";
}

// 10. Active Run Timer & Saved Sessions
function getCurrentRunSummary() {
  if (!requireValidPlan()) return null;
  const { startMins, duration, dateStr, homeByMins: homeBy } = readRunPlan();
  const startHour = Math.floor(startMins / 60);
  const weather = getHourData(startHour, dateStr);

  return {
    location: appState.location.name,
    date: formatDateLabel(dateStr),
    start: formatMinutesTo12Hr(startMins),
    finish: formatMinutesTo12Hr(startMins + duration),
    duration,
    homeBy: homeBy === null ? "flexible" : formatMinutesTo12Hr(homeBy),
    weather: `${formatTemp(weather.tempF)} · ${weather.shortForecast}`,
    status: document.getElementById("window-status-title")?.textContent || "Planned"
  };
}

function updateRunActionState() {
  const startButton = document.getElementById("btn-start-run");
  const feedback = document.getElementById("run-action-feedback");
  if (!startButton || !feedback) return;

  if (appState.runStarted) {
    startButton.textContent = "Run in progress";
    feedback.textContent = "Your run is underway. Stay aware of changing conditions.";
  } else {
    startButton.textContent = "Start run";
    feedback.textContent = "";
  }
}

function renderSavedRun() {
  const box = document.getElementById("saved-session-box");
  const summary = document.getElementById("saved-session-summary");
  const status = document.getElementById("saved-session-status");
  if (!box || !summary || !status) return;

  if (!appState.savedRun) {
    box.classList.add("hidden");
    return;
  }

  const run = appState.savedRun;
  box.classList.remove("hidden");
  summary.textContent = `${run.location || appState.location.name} · ${run.date} · ${run.start}–${run.finish} · ${
    run.duration
  } min · ${run.weather}`;
  status.textContent = `Home by ${run.homeBy} · ${run.status}`;
}

function formatTimer(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateActiveRunTimer() {
  const panel = document.getElementById("active-run-panel");
  const display = document.getElementById("run-timer-display");
  const caption = document.getElementById("run-timer-caption");
  const progress = document.getElementById("run-timer-progress");
  const title = document.getElementById("active-run-title");
  const badge = document.getElementById("active-run-badge");
  if (!panel || !display || !caption || !progress || !title || !badge || !appState.savedRun) return;

  const totalSeconds = appState.savedRun.duration * 60;
  const elapsedSeconds = Math.min(
    totalSeconds,
    Math.max(0, Math.floor((Date.now() - appState.runStartedAt) / 1000))
  );
  const remainingSeconds = Math.max(0, totalSeconds - elapsedSeconds);
  const complete = appState.runCompleted || elapsedSeconds >= totalSeconds;

  panel.classList.remove("hidden");
  display.textContent = formatTimer(complete ? totalSeconds : elapsedSeconds);
  progress.style.width = `${(elapsedSeconds / totalSeconds) * 100}%`;

  if (complete) {
    appState.runCompleted = true;
    appState.runStarted = false;
    saveState();
    title.textContent = "Run complete";
    badge.textContent = "DONE";
    caption.textContent = "Nice work! Add a note below to record how your clothing and timing worked.";
    clearInterval(runTimerInterval);
    runTimerInterval = null;
    document.getElementById("btn-finish-run").textContent = "Run finished";
    updateRunActionState();
  } else {
    title.textContent = "Run in progress";
    badge.textContent = "LIVE";
    caption.textContent = `Elapsed · ${formatTimer(remainingSeconds)} remaining`;
  }
}

function startRunTimer() {
  clearInterval(runTimerInterval);
  updateActiveRunTimer();
  runTimerInterval = setInterval(updateActiveRunTimer, 1000);
}

document.getElementById("btn-start-run")?.addEventListener("click", () => {
  const summary = getCurrentRunSummary();
  if (!summary) return;
  appState.savedRun = summary;
  appState.runStarted = true;
  appState.runCompleted = false;
  appState.runStartedAt = Date.now();
  saveState();
  renderSavedRun();
  updateRunActionState();
  showScreen("screen-saved");
  startRunTimer();
});

document.getElementById("btn-save-session")?.addEventListener("click", () => {
  const summary = getCurrentRunSummary();
  if (!summary) return;
  appState.savedRun = summary;
  saveState();
  renderSavedRun();
  showScreen("screen-saved");
});

document.getElementById("btn-finish-run")?.addEventListener("click", () => {
  if (!appState.runStarted || !appState.savedRun) return;
  appState.runCompleted = true;
  updateActiveRunTimer();
});

// 11. Session Reflections (Persisted in localStorage)
function textElement(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function renderAnnotations() {
  const feed = document.getElementById("annotations-history");
  if (!feed) return;

  if (appState.annotations.length === 0) {
    feed.innerHTML = `<p class="helper-text" style="margin: 4px 0;">No session notes saved yet. Add a reflection after your run to build your personal log.</p>`;
    return;
  }

  feed.replaceChildren(...appState.annotations.map((a) => {
    const item = textElement("div", "annotation-item");
    const meta = textElement("div", "ann-meta");
    const tag = textElement("span", "ann-tag", a.feelingTag);
    const date = textElement("span", "", `${a.date} `);
    const remove = textElement("button", "delete-note-btn", "\u00d7");
    remove.type = "button";
    remove.dataset.deleteId = a.id;
    remove.title = "Delete note";
    date.append(remove);
    meta.append(tag, date);
    const paragraph = textElement("p");
    paragraph.append(textElement("strong", "", `${a.gearSummary}:`), document.createTextNode(` ${a.note}`));
    item.append(meta, paragraph);
    return item;
  }));
}

document.getElementById("annotations-history")?.addEventListener("click", (e) => {
  const delBtn = e.target.closest("[data-delete-id]");
  if (!delBtn) return;
  const noteId = delBtn.dataset.deleteId;
  appState.annotations = appState.annotations.filter((a) => a.id !== noteId);
  saveState();
  renderAnnotations();
});

document.querySelectorAll("#annotation-tags .tag-pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    appState.selectedFeelingTag = pill.dataset.tag;
    document.querySelectorAll("#annotation-tags .tag-pill").forEach((p) => {
      p.classList.toggle("active", p === pill);
    });
  });
});

document.getElementById("btn-add-annotation")?.addEventListener("click", () => {
  const noteInput = document.getElementById("session-note-input");
  const text = (noteInput?.value || "").trim();
  if (!text) return;
  if (!requireValidPlan()) return;

  const startMins = parseTimeToMinutes(document.getElementById("start-time-input")?.value || "06:30");
  const dateStr = document.getElementById("run-date-input")?.value || getDefaultDateString();
  const h = getHourData(Math.floor(startMins / 60), dateStr);

  const baseLabel = document.getElementById("gear-base-title")?.textContent || "Base top";
  const hasLayer = document.getElementById("gear-layer")?.checked;
  const gearSummary = hasLayer ? `${baseLabel} + Removable layer` : baseLabel;

  appState.annotations.unshift({
    id: `note-${Date.now()}`,
    date: `${appState.location.name} · ${formatDateLabel(dateStr)} (${
      appState.activity === "run-walk" ? "Run-walk" : "Running"
    } · ${formatTemp(h.tempF)})`,
    feelingTag: appState.selectedFeelingTag,
    gearSummary,
    note: text
  });
  noteInput.value = "";
  saveState();
  renderAnnotations();
});

// 12. Location Search & Browser Geolocation
function selectLocation(name, lat, lon) {
  appState.location = { name, lat: Number(lat), lon: Number(lon) };
  saveState();
  const statusEl = document.getElementById("location-status-msg");
  if (statusEl) statusEl.textContent = `Selected ${name}. Fetching live forecast...`;
  fetchLiveWeatherForLocation(appState.location.lat, appState.location.lon);
}

async function searchLocations() {
  const input = document.getElementById("location-search-input");
  const resultsContainer = document.getElementById("location-search-results");
  const query = (input?.value || "").trim();
  if (!query || !resultsContainer) return;

  resultsContainer.replaceChildren(textElement("p", "helper-text", `Searching for "${query}"...`));
  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=en&format=json`
    );
    const data = await res.json();
    const results = data.results || [];
    if (results.length === 0) {
      resultsContainer.innerHTML = `<p class="helper-text">No matching cities found. Try another name.</p>`;
      return;
    }

    resultsContainer.replaceChildren(...results.map((item) => {
      const region = item.admin1 ? `, ${item.admin1}` : "";
      const country = item.country_code ? ` (${item.country_code})` : "";
      const displayName = `${item.name}${region}${country}`;
      const button = textElement("button", "search-result-item");
      button.type = "button";
      button.dataset.lat = item.latitude;
      button.dataset.lon = item.longitude;
      button.dataset.name = displayName;
      button.append(textElement("strong", "", displayName),
        textElement("span", "", `${Number(item.latitude).toFixed(2)}, ${Number(item.longitude).toFixed(2)}`));
      return button;
    }));
  } catch {
    resultsContainer.innerHTML = `<p class="helper-text">Search failed. Please check your network connection.</p>`;
  }
}

document.getElementById("btn-search-location")?.addEventListener("click", searchLocations);
document.getElementById("location-search-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    searchLocations();
  }
});

document.getElementById("location-search-results")?.addEventListener("click", (e) => {
  const item = e.target.closest(".search-result-item");
  if (!item) return;
  selectLocation(item.dataset.name, item.dataset.lat, item.dataset.lon);
  document.getElementById("location-search-results").innerHTML = "";
  showScreen("screen-plan");
});

document.querySelectorAll("#quick-locations [data-lat]").forEach((btn) => {
  btn.addEventListener("click", () => {
    selectLocation(btn.dataset.name, btn.dataset.lat, btn.dataset.lon);
    showScreen("screen-plan");
  });
});

document.getElementById("btn-use-geolocation")?.addEventListener("click", () => {
  const statusEl = document.getElementById("location-status-msg");
  if (!navigator.geolocation) {
    if (statusEl) statusEl.textContent = "Geolocation is not supported by your browser.";
    return;
  }

  if (statusEl) statusEl.textContent = "Requesting your current location...";
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude, longitude } = pos.coords;
      let placeName = `My Location (${latitude.toFixed(2)}, ${longitude.toFixed(2)})`;
      try {
        const revRes = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=10`
        );
        if (revRes.ok) {
          const revData = await revRes.json();
          const city =
            revData.address?.city ||
            revData.address?.town ||
            revData.address?.village ||
            revData.address?.county;
          const state = revData.address?.state;
          if (city) placeName = state ? `${city}, ${state}` : city;
        }
      } catch {
        // Keep coordinate fallback name if reverse geocoding fails
      }
      selectLocation(placeName, latitude, longitude);
      showScreen("screen-plan");
    },
    () => {
      if (statusEl) {
        statusEl.textContent = "Location permission denied or unavailable. Search for your city below.";
      }
    },
    { enableHighAccuracy: false, timeout: 10000 }
  );
});

// 13. Preferences & Live Refresh Controls
document.querySelectorAll("[data-unit]").forEach((btn) => {
  btn.classList.toggle("active", btn.dataset.unit === appState.units);
  btn.addEventListener("click", () => {
    appState.units = btn.dataset.unit;
    saveState();
    document.querySelectorAll("[data-unit]").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    updateRunCalculations();
  });
});

document.getElementById("btn-refresh-weather")?.addEventListener("click", async () => {
  const fb = document.getElementById("refresh-feedback");
  if (fb) fb.textContent = "Refreshing live weather...";
  await fetchLiveWeatherForLocation(appState.location.lat, appState.location.lon);
  if (fb) fb.textContent = weatherState.error || `Updated at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
});

document.getElementById("btn-clear-data")?.addEventListener("click", () => {
  try { localStorage.removeItem(STORAGE_KEY); } catch (err) { console.warn("Unable to clear local storage:", err); }
  clearInterval(runTimerInterval);
  runTimerInterval = null;
  document.getElementById("active-run-panel").classList.add("hidden");
  document.getElementById("btn-finish-run").textContent = "Finish run";
  appState = structuredClone(defaultState);
  saveState();
  fetchLiveWeatherForLocation(appState.location.lat, appState.location.lon);
  renderAnnotations();
  renderSavedRun();
  updateRunCalculations();
  const fb = document.getElementById("refresh-feedback");
  if (fb) fb.textContent = "Saved notes and preferences have been reset.";
});

function renderTimeBlocksList() { 
  const listEl = document.getElementById("timeblocks-list"); 
  if (!listEl) return; 
  const blocks = Array.isArray(appState.timeBlocks) ? appState.timeBlocks : []; 
  if (!blocks.length) { 
    listEl.innerHTML = `<p class="helper-text" style="margin: 0;">No time blocks added yet.</p>`; 
    return; 
  } 
  listEl.replaceChildren(...blocks.map((block) => { 
    const item = textElement("div", `timeblock-item${block.enabled ? "" : " disabled"}`); 
    const meta = textElement("div", "timeblock-meta"); 
    meta.append( 
      textElement("strong", "", block.label || "Time block"), 
      textElement("span", "", `${formatMinutesTo12Hr(block.startMins)}–${formatMinutesTo12Hr(block.endMins)} · ${formatDaysSummary(block.days)}`) 
    ); 
    const actions = textElement("div", "timeblock-actions"); 
    const toggleLabel = document.createElement("label"); 
    toggleLabel.className = "block-toggle"; 
    toggleLabel.title = block.enabled ? "Disable time block" : "Enable time block"; 
    const checkbox = document.createElement("input"); 
    checkbox.type = "checkbox"; 
    checkbox.checked = Boolean(block.enabled); 
    checkbox.addEventListener("change", () => { 
      block.enabled = checkbox.checked; 
      saveState(); 
      updateAllViews(); 
    }); 
    const slider = document.createElement("span"); 
    slider.className = "block-slider"; 
    toggleLabel.append(checkbox, slider); 
    const delBtn = textElement("button", "btn-delete-block", "Delete"); 
    delBtn.type = "button"; 
    delBtn.addEventListener("click", () => { 
      appState.timeBlocks = appState.timeBlocks.filter((b) => b.id !== block.id); 
      saveState(); 
      updateAllViews(); 
    }); 
    actions.append(toggleLabel, delBtn); 
    item.append(meta, actions); 
    return item; 
  })); 
} 

document.querySelectorAll("#timeblock-days-picker .day-pill").forEach((pill) => { 
  pill.addEventListener("click", () => { 
    pill.classList.toggle("active"); 
  }); 
}); 

document.getElementById("btn-add-timeblock")?.addEventListener("click", () => { 
  const labelInput = document.getElementById("timeblock-label-input"); 
  const startInput = document.getElementById("timeblock-start-input"); 
  const endInput = document.getElementById("timeblock-end-input"); 
  const feedback = document.getElementById("timeblock-feedback"); 
  const label = (labelInput?.value || "").trim() || "Time block"; 
  const startMins = parseTimeToMinutes(startInput?.value || ""); 
  const endMins = parseTimeToMinutes(endInput?.value || ""); 
  const selectedDays = Array.from(document.querySelectorAll("#timeblock-days-picker .day-pill.active")) 
    .map((btn) => Number(btn.dataset.day)) 
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6); 
  if (startMins === null || endMins === null) { 
    if (feedback) feedback.textContent = "Enter valid start and end times."; 
    return; 
  } 
  if (startMins === endMins) { 
    if (feedback) feedback.textContent = "Start and end times cannot be the same."; 
    return; 
  } 
  if (!selectedDays.length) { 
    if (feedback) feedback.textContent = "Select at least one day of the week."; 
    return; 
  } 
  appState.timeBlocks.push({ 
    id: `tb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, 
    label, 
    startMins, 
    endMins, 
    days: selectedDays.sort((a, b) => a - b), 
    enabled: true 
  }); 
  saveState(); 
  if (feedback) feedback.textContent = `Added "${label}" (${formatDaysSummary(selectedDays)}).`; 
  if (labelInput) labelInput.value = "Work"; 
  updateAllViews(); 
}); 

// 14. Inputs & App Initialization
["run-date-input", "start-time-input", "duration-input", "home-by-input"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener("input", updateRunCalculations);
});

function updateAllViews() {
  updateRunCalculations();
  renderAnnotations();
  renderSavedRun();
  renderTimeBlocksList();
}

function initApp() {
  const dateInput = document.getElementById("run-date-input");
  if (dateInput && !dateInput.value) {
    dateInput.value = getDefaultDateString();
  }

  const startInput = document.getElementById("start-time-input");
  if (startInput) {
    startInput.value = getDefaultStartTimeString();
  }

  if (appState.runStarted && appState.savedRun) {
    startRunTimer();
  }

  updateAllViews();
  fetchLiveWeatherForLocation(appState.location.lat, appState.location.lon);
}

initApp();
