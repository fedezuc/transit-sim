/* views.js — Analytics + Prediction views (ported from the webapp).
   Classic (non-module) script. Uses the global Chart (Chart.js from CDN).
   Self-contained: includes the webapp's train-type / colour helpers so it does
   not depend on the map module. Data is fetched from /data/*.json. */
(function () {
  "use strict";

  /* ---------- train-type classification, colours, badges (from trains.js) ---------- */
  var TRAIN_CLASSES = {
    long_distance: { label: "Long-distance", color: "#E2231A", text: "#ffffff" },
    regional:      { label: "Regional",      color: "#2b5fb3", text: "#ffffff" },
    suburban:      { label: "S-Bahn",        color: "#1f9d55", text: "#ffffff" },
    bus:           { label: "Bus / SEV",     color: "#7a3fa0", text: "#ffffff" },
    other:         { label: "Other",         color: "#6b7280", text: "#ffffff" }
  };
  var LONG_DISTANCE = new Set(["ICE","IC","EC","ECE","RJ","RJX","TGV","FLX","NJ","EN","EST","EUR","ES","D"]);
  var SUBURBAN = new Set(["S"]);
  var BUS = new Set(["Bus","SEV"]);
  function trainClass(tc) {
    if (!tc) return "other";
    if (LONG_DISTANCE.has(tc)) return "long_distance";
    if (SUBURBAN.has(tc)) return "suburban";
    if (BUS.has(tc)) return "bus";
    return "regional";
  }
  function classColor(tc) { return TRAIN_CLASSES[trainClass(tc)].color; }
  function trainBadgeSVG(tc, size) {
    size = size || 22;
    var cls = trainClass(tc);
    var c = TRAIN_CLASSES[cls];
    var code = (tc || "?").slice(0, 4);
    var w = Math.max(26, code.length * 8 + 14);
    if (cls === "suburban") {
      return '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" xmlns="http://www.w3.org/2000/svg">' +
        '<circle cx="' + (size/2) + '" cy="' + (size/2) + '" r="' + (size/2-1) + '" fill="' + c.color + '"/>' +
        '<text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="' + (size*0.55) + '" fill="#fff">' + code + '</text></svg>';
    }
    return '<svg viewBox="0 0 ' + w + ' ' + size + '" width="' + w + '" height="' + size + '" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x="0.5" y="0.5" rx="4" ry="4" width="' + (w-1) + '" height="' + (size-1) + '" fill="' + c.color + '"/>' +
      '<text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700" font-size="' + (size*0.55) + '" fill="' + c.text + '">' + code + '</text></svg>';
  }
  /* delay colour scale (webapp green -> amber -> red) */
  function delayColor(min) {
    if (min == null) return "#9ca3af";
    if (min <= 1)  return "#1f9d55";
    if (min <= 2)  return "#7bb662";
    if (min <= 3)  return "#e3b505";
    if (min <= 5)  return "#f08c00";
    if (min <= 8)  return "#e8590c";
    return "#c92a2a";
  }

  /* ================================ DASHBOARD ================================ */
  var Dashboard = (function () {
    var WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    var CAUSE_LABEL = {
      none: "No active cause", operational_capacity: "Operational capacity",
      infrastructure_fault: "Infrastructure fault", external: "External",
      construction: "Construction", vehicle_technical: "Vehicle technical",
      staff: "Staff", weather_environment: "Weather", info_other: "Other / info"
    };
    Chart.defaults.color = "#9aa7c4";
    Chart.defaults.borderColor = "#283354";
    Chart.defaults.font.family = "-apple-system, Segoe UI, Roboto, sans-serif";
    var built = false;

    function build(D) {
      if (built) return; built = true;
      Dref = D;
      kpis(D.kpi);
      typeChart(D.by_train_category);
      stationTable(D.stations);
      renderHour(); renderWeekday(); renderCause(); renderDaily();
      buildChips("hourTypes", TYPE_META.concat([{ k: "all", label: "All trains", color: ALL_COLOR }]), state.hourActive, renderHour);
      buildChips("wdTypes", TYPE_META, state.wdActive, renderWeekday);
      segWire("hourMetric", function (m) { state.hourMetric = m; renderHour(); });
      segWire("wdMetric",   function (m) { state.wdMetric = m; renderWeekday(); });
      segWire("causeMetric", function (m) { state.causeMetric = m; renderCause(); });
      segWire("dailyMode",  function (m) { state.dailyMode = m; renderDaily(); });
      var vol = document.getElementById("hourVol");
      if (vol) vol.onchange = function () { state.hourVol = vol.checked; renderHour(); };
    }

    function kpis(k) {
      var items = [
        { v: (k.n / 1e6).toFixed(1) + "M", l: "Stop records (test)", s: k.d0 + " → " + k.d1 },
        { v: k.stations.toLocaleString(), l: "Stations covered", s: "with ≥1 classified service" },
        { v: k.avg_delay + " min", l: "Average delay", s: "mean over all stops" },
        { v: k.pct_ontime + "%", l: "On time or early", s: "delay ≤ 0 min" },
        { v: k.pct6 + "%", l: "Late ≥ 6 min", s: "DB punctuality threshold" },
        { v: (k.train_rows / 1e6).toFixed(0) + "M", l: "Training rows", s: "decision points" }
      ];
      document.getElementById("kpis").innerHTML = items.map(function (i) {
        return '<div class="kpi"><div class="v">' + i.v + '</div><div class="l">' + i.l + '</div><div class="s">' + i.s + '</div></div>';
      }).join("");
      document.getElementById("dashSub").textContent =
        "Real Deutsche Bahn IRIS stop records · " + k.d0 + " to " + k.d1 + " · " + (k.n/1e6).toFixed(1) + "M classified stops.";
    }

    var grad = function (ctx, c1, c2) {
      var g = ctx.createLinearGradient(0, 0, 0, 300);
      g.addColorStop(0, c1); g.addColorStop(1, c2); return g;
    };

    var TYPE_META = [
      { k: "suburban",      label: "S-Bahn",        color: "#2bb3a3" },
      { k: "regional",      label: "Regional",      color: "#5b8cff" },
      { k: "long_distance", label: "Long-distance", color: "#e8590c" },
      { k: "other",         label: "Other",         color: "#b07cff" }
    ];
    var ALL_COLOR = "#9aa7c4";
    var metricLabel = function (m) { return m === "p95" ? "95th-pctl delay (min)" : m === "median" ? "Median delay (min)" : "Mean delay (min)"; };
    var fmtN = function (n) { return n == null ? "" : n >= 1000 ? (n / 1000).toFixed(0) + "k" : String(n); };

    var Dref = null;
    var chHourInst, chWeekdayInst, chCauseInst, chDailyInst;
    var state = {
      hourMetric: "mean", hourVol: false,
      hourActive: new Set(["suburban", "regional", "long_distance", "other", "all"]),
      wdMetric: "mean", wdActive: new Set(["suburban", "regional", "long_distance", "other"]),
      causeMetric: "mean", dailyMode: "raw"
    };

    function segWire(id, cb) {
      var seg = document.getElementById(id);
      if (!seg) return;
      seg.querySelectorAll("button").forEach(function (b) {
        b.onclick = function () {
          seg.querySelectorAll("button").forEach(function (x) { x.classList.remove("active"); });
          b.classList.add("active");
          cb(b.dataset.m);
        };
      });
    }

    function hourSeries(metric) {
      var byType = {}; TYPE_META.forEach(function (t) { byType[t.k] = Array(24).fill(null); });
      (Dref.by_hour_type || []).forEach(function (r) { if (byType[r.t]) byType[r.t][r.h] = r[metric]; });
      var all = Array(24).fill(null), vol = Array(24).fill(null);
      (Dref.by_hour2 || []).forEach(function (r) { all[r.h] = r[metric]; vol[r.h] = r.n; });
      return { byType: byType, all: all, vol: vol };
    }
    var lineDS = function (label, data, color) {
      return { type: "line", label: label, data: data, borderColor: color, backgroundColor: color,
        borderWidth: 2.4, tension: .35, pointRadius: 0, pointHoverRadius: 4, spanGaps: true, order: 1, yAxisID: "y" };
    };
    function renderHour() {
      var s = hourSeries(state.hourMetric), ds = [];
      if (state.hourVol) ds.push({ type: "bar", label: "Stops", data: s.vol, yAxisID: "yVol",
        backgroundColor: "rgba(120,134,168,.16)", borderWidth: 0, order: 9, barPercentage: .96, categoryPercentage: .98 });
      TYPE_META.forEach(function (t) { if (state.hourActive.has(t.k)) ds.push(lineDS(t.label, s.byType[t.k], t.color)); });
      if (state.hourActive.has("all"))
        ds.push(Object.assign(lineDS("All trains", s.all, ALL_COLOR), { borderDash: [5, 4], borderWidth: 1.8 }));
      var labels = Array.from({ length: 24 }, function (_, h) { return String(h).padStart(2, "0"); });
      var cfg = { data: { labels: labels, datasets: ds },
        options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
          plugins: { legend: { display: false }, tooltip: { callbacks: {
            label: function (c) { return c.dataset.yAxisID === "yVol" ? "Stops: " + c.parsed.y.toLocaleString()
              : c.dataset.label + ": " + (c.parsed.y == null ? "–" : c.parsed.y.toFixed(1)) + " min"; } } } },
          scales: { y: { beginAtZero: true, title: { display: true, text: metricLabel(state.hourMetric) } },
            yVol: { display: state.hourVol, position: "right", beginAtZero: true, grid: { drawOnChartArea: false },
              title: { display: true, text: "Stops / hour" }, ticks: { callback: function (v) { return fmtN(v); } } },
            x: { title: { display: true, text: "Hour of day" } } } } };
      if (chHourInst) chHourInst.destroy();
      chHourInst = new Chart(document.getElementById("chHour"), cfg);
    }

    function renderWeekday() {
      var by = {}; TYPE_META.forEach(function (t) { by[t.k] = Array(7).fill(null); });
      (Dref.by_weekday_type || []).forEach(function (r) { if (by[r.t]) by[r.t][r.w] = r[state.wdMetric]; });
      var ds = TYPE_META.filter(function (t) { return state.wdActive.has(t.k); }).map(function (t) {
        return { label: t.label, data: by[t.k], backgroundColor: t.color, borderRadius: 4, borderSkipped: false }; });
      var cfg = { type: "bar", data: { labels: WD, datasets: ds },
        options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
          plugins: { legend: { display: false }, tooltip: { callbacks: {
            label: function (c) { return c.dataset.label + ": " + (c.parsed.y == null ? "–" : c.parsed.y.toFixed(1)) + " min"; } } } },
          scales: { y: { beginAtZero: true, title: { display: true, text: metricLabel(state.wdMetric) } } } } };
      if (chWeekdayInst) chWeekdayInst.destroy();
      chWeekdayInst = new Chart(document.getElementById("chWeekday"), cfg);
    }

    function buildChips(elId, items, activeSet, onChange) {
      var el = document.getElementById(elId);
      if (!el) return;
      el.innerHTML = items.map(function (t) {
        return '<span class="chip ' + (activeSet.has(t.k) ? "" : "off") + '" data-k="' + t.k + '" style="color:' + t.color + '"><span class="dot"></span>' + t.label + '</span>';
      }).join("");
      el.querySelectorAll(".chip").forEach(function (c) {
        c.onclick = function () {
          var k = c.dataset.k;
          if (activeSet.has(k)) activeSet.delete(k); else activeSet.add(k);
          c.classList.toggle("off");
          onChange();
        };
      });
    }

    function typeChart(d) {
      var top = d.slice(0, 16);
      new Chart(document.getElementById("chType"), {
        type: "bar",
        data: { labels: top.map(function (r) { return r.tc; }),
          datasets: [{ label: "Avg delay (min)", data: top.map(function (r) { return r.avg; }),
            backgroundColor: top.map(function (r) { return classColor(r.tc); }), borderRadius: 5 }] },
        options: Object.assign({ indexAxis: "y" }, baseOpts("min"), { plugins: { legend: { display: false }, tooltip: tt(top) } })
      });
    }

    function movingAvg(arr, w) {
      return arr.map(function (_, i) {
        var a = Math.max(0, i - w + 1), seg = arr.slice(a, i + 1);
        return +(seg.reduce(function (s, v) { return s + v; }, 0) / seg.length).toFixed(2);
      });
    }
    function renderDaily() {
      var d = Dref.daily;
      var ctx = document.getElementById("chDaily").getContext("2d");
      var raw = d.map(function (r) { return r.avg; });
      var data = state.dailyMode === "ma7" ? movingAvg(raw, 7) : raw;
      var lab = state.dailyMode === "ma7" ? "7-day avg delay (min)" : "Avg delay (min)";
      var cfg = { type: "line",
        data: { labels: d.map(function (r) { return r.d.slice(5); }),
          datasets: [{ label: lab, data: data, borderColor: "#5b8cff",
            backgroundColor: grad(ctx, "rgba(91,140,255,.35)", "rgba(91,140,255,0)"),
            fill: true, tension: state.dailyMode === "ma7" ? .25 : .35, pointRadius: 0, borderWidth: 2 }] },
        options: Object.assign({}, baseOpts("min"), { interaction: { mode: "index", intersect: false },
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return c.parsed.y.toFixed(2) + " min"; } } } } }) };
      if (chDailyInst) chDailyInst.destroy();
      chDailyInst = new Chart(ctx, cfg);
    }

    function renderCause() {
      var rows = Dref.by_cause.filter(function (r) { return r.c !== "none"; }).slice();
      var vol = state.causeMetric === "vol";
      rows.sort(function (a, b) { return vol ? b.n - a.n : b.avg - a.avg; });
      var data = rows.map(function (r) { return vol ? r.n : r.avg; });
      var colors = rows.map(function (r) { return vol ? "#5b8cff" : delayColor(r.avg); });
      var cfg = { type: "bar",
        data: { labels: rows.map(function (r) { return CAUSE_LABEL[r.c] || r.c; }),
          datasets: [{ label: vol ? "Stops" : "Avg delay (min)", data: data, backgroundColor: colors, borderRadius: 5 }] },
        options: { indexAxis: "y", responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { callbacks: {
            label: function (c) { return rows[c.dataIndex].avg.toFixed(1) + " min avg · " + rows[c.dataIndex].n.toLocaleString() + " stops"; } } } },
          scales: { x: { beginAtZero: true, title: { display: true, text: vol ? "Stops (when active)" : "min" },
            ticks: { callback: function (v) { return vol ? fmtN(v) : v; } } } } } };
      if (chCauseInst) chCauseInst.destroy();
      chCauseInst = new Chart(document.getElementById("chCause"), cfg);
    }

    function stationTable(stations) {
      var rows = stations.filter(function (s) { return s.n >= 5000; }).sort(function (a, b) { return b.avg - a.avg; }).slice(0, 12);
      var head = '<tr><th>Station</th><th class="num">Avg</th><th class="num">≥6m</th><th class="num">Stops</th></tr>';
      var body = rows.map(function (s) {
        return '<tr><td class="badge-cell">' + trainBadgeSVG(s.tc, 18) + ' ' + s.name + '</td>' +
          '<td class="num"><span class="pill" style="background:' + delayColor(s.avg) + '">' + s.avg.toFixed(1) + '</span></td>' +
          '<td class="num">' + s.pct6 + '%</td>' +
          '<td class="num">' + (s.n / 1000).toFixed(0) + 'k</td></tr>';
      }).join("");
      document.getElementById("tblStations").innerHTML = head + body;
    }

    function tt(arr) {
      return { callbacks: { afterLabel: function (c) {
        return arr[c.dataIndex].n.toLocaleString() + " stops · " + (arr[c.dataIndex].pct6 != null ? arr[c.dataIndex].pct6 + "% ≥6m" : ""); } } };
    }
    function baseOpts(unit, scales) {
      return { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
        scales: Object.assign({ y: { beginAtZero: true, title: { display: true, text: unit } } }, scales || {}) };
    }

    return { build: build };
  })();

  /* ================================ PREDICTION ================================ */
  var Prediction = (function () {
    var built = false;
    var TIERS = [
      { name: "Tier A - Own dynamics", color: "#5b8cff",
        feats: "cur_delay, arr_delay_s, dwell_delay_min, section_delay_s, delay_delta_1/2, delay_ewma_3, msg_count_s, stops_done, stops_remaining, sched_runtime, sched_buffer, cause_family, planned_hour, planned_weekday",
        note: "How this train is already behaving - its current delay and recent trend." },
      { name: "Tier B - Live network state", color: "#1f9d55",
        feats: "prec_train_delay_eva/next/section, headway_prec_eva, corr_delay_15m/30m, corr_delay_p90_15m, corr_traincount_15m, node_inflow_delay, bottleneck_rank_eva/next",
        note: "What the trains around it are doing - congestion and knock-on delay." },
      { name: "Tier D - Context", color: "#e3b505",
        feats: "station_category, traffic_type, train_category, train_class, line, operator",
        note: "Static context: station importance, service type and operator." }
    ];
    function overallByHorizon(metrics, model) {
      var best = {};
      for (var i = 0; i < metrics.length; i++) {
        var m = metrics[i];
        if (m.model !== model || m.traffic_type != null || m.station_category != null) continue;
        if (!best[m.horizon] || m.n > best[m.horizon].n) best[m.horizon] = m;
      }
      return Object.values(best).sort(function (a, b) { return a.horizon - b.horizon; });
    }
    function build(D) {
      if (built) return; built = true;
      var lgb = overallByHorizon(D.metrics, "lightgbm");
      var zero = overallByHorizon(D.metrics, "predict_zero");
      predKpis(D, lgb, zero);
      maeChart(lgb, zero);
      skillChart(lgb);
      segChart(D.metrics);
      tiers();
    }
    function predKpis(D, lgb, zero) {
      var h1 = lgb.find(function (m) { return m.horizon === 1; }), z1 = zero.find(function (m) { return m.horizon === 1; });
      var avgSkill = (lgb.reduce(function (a, m) { return a + m.skill_vs_zero; }, 0) / lgb.length) * 100;
      var items = [
        { v: (D.kpi.test_rows / 1e6).toFixed(0) + "M", l: "Decision points (test)", s: "across 5 horizons" },
        { v: h1.mae.toFixed(2) + " min", l: "MAE @ 1 stop", s: "baseline " + z1.mae.toFixed(2) },
        { v: "+" + (h1.skill_vs_zero * 100).toFixed(1) + "%", l: "Skill @ 1 stop", s: "vs predict-zero" },
        { v: avgSkill.toFixed(1) + "%", l: "Avg skill", s: "mean over horizons" },
        { v: (h1["f1@6"] * 100).toFixed(0) + "%", l: "F1 - late >= 6 min", s: "@ 1 stop" }
      ];
      document.getElementById("predKpis").innerHTML = items.map(function (i) {
        return '<div class="kpi"><div class="v">' + i.v + '</div><div class="l">' + i.l + '</div><div class="s">' + i.s + '</div></div>'; }).join("");
    }
    function maeChart(lgb, zero) {
      var labels = lgb.map(function (m) { return m.horizon + " stop" + (m.horizon > 1 ? "s" : ""); });
      new Chart(document.getElementById("chMae"), {
        type: "bar",
        data: { labels: labels, datasets: [
          { label: "Predict-zero (baseline)", data: zero.map(function (m) { return m.mae; }), backgroundColor: "#5b6688", borderRadius: 4 },
          { label: "LightGBM", data: lgb.map(function (m) { return m.mae; }), backgroundColor: "#5b8cff", borderRadius: 4 } ] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "top" } },
          scales: { y: { beginAtZero: true, title: { display: true, text: "MAE (min)" } }, x: { title: { display: true, text: "Prediction horizon" } } } }
      });
    }
    function skillChart(lgb) {
      new Chart(document.getElementById("chSkill"), {
        type: "line",
        data: { labels: lgb.map(function (m) { return m.horizon; }), datasets: [{
          label: "Skill vs persistence (%)", data: lgb.map(function (m) { return +(m.skill_vs_zero * 100).toFixed(2); }),
          borderColor: "#1f9d55", backgroundColor: "rgba(31,157,85,.18)", fill: true, tension: .3,
          pointRadius: 4, pointBackgroundColor: "#1f9d55", borderWidth: 2 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true, title: { display: true, text: "% error reduction" } }, x: { title: { display: true, text: "Horizon (stops ahead)" } } } }
      });
    }
    function segChart(metrics) {
      var segs = metrics.filter(function (m) { return m.horizon === 1 && m.traffic_type != null; });
      var order = ["long_distance", "regional", "suburban", "other"];
      var label = { long_distance: "Long-distance", regional: "Regional", suburban: "S-Bahn", other: "Other" };
      var lgb = order.map(function (t) { return segs.find(function (m) { return m.traffic_type === t && m.model === "lightgbm"; }); });
      var zero = order.map(function (t) { return segs.find(function (m) { return m.traffic_type === t && m.model === "predict_zero"; }); });
      new Chart(document.getElementById("chSeg"), {
        type: "bar",
        data: { labels: order.map(function (t) { return label[t]; }), datasets: [
          { label: "Baseline", data: zero.map(function (m) { return m ? m.mae : null; }), backgroundColor: "#5b6688", borderRadius: 4 },
          { label: "LightGBM", data: lgb.map(function (m) { return m ? m.mae : null; }), backgroundColor: "#1f9d55", borderRadius: 4 } ] },
        options: { responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: "top" }, tooltip: { callbacks: { afterLabel: function (c) {
            return c.datasetIndex === 1 && lgb[c.dataIndex] ? "skill +" + (lgb[c.dataIndex].skill_vs_zero * 100).toFixed(1) + "%" : ""; } } } },
          scales: { y: { beginAtZero: true, title: { display: true, text: "MAE (min)" } } } }
      });
    }
    function tiers() {
      var html = TIERS.map(function (t) {
        return '<div class="tier" style="border-color:' + t.color + '"><b>' + t.name + '</b>' +
          '<div style="font-size:12px;color:var(--muted);margin:4px 0 6px">' + t.note + '</div>' +
          '<div style="font-size:11.5px;color:#c9d4ee;line-height:1.5">' + t.feats + '</div></div>'; }).join("") +
        '<div class="notice">Label is the per-leg <b>change</b> in delay; the level itself is withheld ' +
        'to avoid leakage. Persistence is a strong baseline, so single-digit skill still reflects real ' +
        'predictive signal on top of it.</div>';
      document.getElementById("tiers").innerHTML = html;
    }
    return { build: build };
  })();

  /* ================================ DATA + TABS ================================ */
  var FILES = ["kpi", "stations", "by_train_category", "by_hour_type", "by_hour2",
    "by_weekday_type", "by_cause", "daily", "metrics"];
  var dataPromise = null;
  function loadData() {
    if (dataPromise) return dataPromise;
    dataPromise = Promise.all(FILES.map(function (f) {
      return fetch("data/" + f + ".json").then(function (r) {
        if (!r.ok) throw new Error("Failed to load " + f + ".json (" + r.status + ")");
        return r.json();
      });
    })).then(function (vals) {
      var out = {};
      FILES.forEach(function (f, i) { out[f] = vals[i]; });
      return out;
    });
    return dataPromise;
  }

  function showView(id) {
    var buttons = document.querySelectorAll("nav.tabs button");
    buttons.forEach(function (b) { b.classList.toggle("active", b.dataset.view === id); });
    document.querySelectorAll(".view").forEach(function (v) { v.classList.toggle("active", v.id === id); });
    document.body.classList.toggle("on-map", id === "map-view");
    if (id === "map-view") {
      if (window.__mapApp && window.__mapApp.onShowMap) window.__mapApp.onShowMap();
    } else {
      loadData().then(function (D) {
        if (id === "dash-view") Dashboard.build(D);
        if (id === "pred-view") Prediction.build(D);
      }).catch(function (e) {
        var sub = document.getElementById("dashSub");
        if (sub) sub.textContent = "Could not load analytics data: " + e.message;
        console.error(e);
      });
    }
  }

  function wireTabs() {
    document.querySelectorAll("nav.tabs button").forEach(function (btn) {
      btn.addEventListener("click", function () { showView(btn.dataset.view); });
    });
    document.body.classList.add("on-map");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireTabs);
  else wireTabs();
})();
