/**
 * Renny audience voting — game client (Ren'Py Web / Emscripten).
 */
(function () {
  "use strict";
  if (window.RennyRemote) return;
  var ws = null, publicOrigin = null, configLoaded = false, uiHost = null, pendingDialogue = null;
  var gameEvents = [], voteState = null, sessionPlayers = 0;
  var qrCorner = "tr", qrVisible = true;
  // Only true when the Renny relay server answers (local run or a real deployment).
  // On static hosting such as GitHub Pages there is no server, so no popup and no websocket.
  var serverOk = false, serverProbed = false;
  var dbg = { close: "-", msgs: 0, last: "-" };
  function dbgText() {
    var st = ws ? ["connecting", "open", "closing", "closed"][ws.readyState] : "none";
    return "ws: " + st + " | last close: " + dbg.close + " | msgs: " + dbg.msgs + " (" + dbg.last + ")";
  }
  function updateDebug() {
    var el = document.getElementById("renny-remote-debug");
    if (el) el.textContent = dbgText();
  }

  function wsUrl() {
    var proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return proto + "//" + window.location.host + "/ws";
  }
  function controllerPageUrl() {
    var base = publicOrigin || window.location.origin;
    return base.replace(/\/$/, "") + "/controller";
  }
  function parseQrParam() {
    var m = window.location.search.match(/[?&]qr=([a-z]+)/i);
    if (!m) return;
    var v = m[1].toLowerCase();
    if (v === "hide" || v === "off" || v === "0") { qrVisible = false; return; }
    var map = { tl: "tl", tr: "tr", bl: "bl", br: "br", topleft: "tl", topright: "tr", bottomleft: "bl", bottomright: "br" };
    if (map[v]) { qrCorner = map[v]; qrVisible = true; }
  }
  function cornerCss(corner) {
    var base = "position:fixed;z-index:99999;background:rgba(0,0,0,0.8);color:#fff;font:12px/1.3 sans-serif;padding:8px;border-radius:8px;max-width:42vw;";
    var pos = { tl: "top:8px;left:8px;", tr: "top:8px;right:8px;", bl: "bottom:8px;left:8px;", br: "bottom:8px;right:8px;" };
    return base + (pos[corner] || pos.tr);
  }
  function isStaticHost() {
    return /\.github\.io$/i.test(window.location.hostname);
  }
  // The relay server answers /renny-remote-config.json with JSON that has a "publicOrigin" key.
  // Static hosts return 404 or an HTML page, which fails this check.
  function probeServer(attempt) {
    if (isStaticHost()) { serverProbed = true; return; }
    fetch("/renny-remote-config.json", { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw { notServer: true };
        var ct = r.headers.get("content-type") || "";
        if (ct.indexOf("json") < 0) throw { notServer: true };
        return r.json();
      })
      .then(function (cfg) {
        if (!cfg || typeof cfg !== "object" || !("publicOrigin" in cfg)) return;
        serverProbed = true;
        serverOk = true;
        if (cfg.publicOrigin) publicOrigin = String(cfg.publicOrigin).replace(/\/$/, "");
        configLoaded = true;
        connect();
      })
      .catch(function (e) {
        if (e && e.notServer) { serverProbed = true; return; }
        // Network error (server still starting): retry a few times.
        if (attempt < 5) window.setTimeout(function () { probeServer(attempt + 1); }, 3000);
        else serverProbed = true;
      });
  }
  function loadRemoteConfig(cb) {
    if (configLoaded) { cb(); return; }
    fetch("/renny-remote-config.json", { cache: "no-store" }).then(function (r) { return r.json(); })
      .then(function (cfg) { if (cfg && cfg.publicOrigin) publicOrigin = String(cfg.publicOrigin).replace(/\/$/, ""); })
      .catch(function () {}).finally(function () { configLoaded = true; cb(); });
  }
  function drawQr() {
    var img = document.getElementById("renny-remote-qr");
    if (img) img.src = "/qr.svg?u=" + encodeURIComponent(controllerPageUrl());
  }
  function ensureUi() {
    if (!serverOk) return;
    if (!qrVisible) { if (uiHost) uiHost.style.display = "none"; return; }
    if (!uiHost) {
      uiHost = document.createElement("div");
      uiHost.id = "renny-remote-ui";
      uiHost.innerHTML =
        '<div style="font-weight:600;margin-bottom:4px;">Audience vote</div>' +
        '<div id="renny-remote-players">Players: 0</div>' +
        '<div id="renny-remote-debug" style="font-size:10px;opacity:0.8;"></div>' +
        '<img id="renny-remote-qr" alt="Controller QR" style="display:block;width:96px;height:96px;margin:6px auto 4px;background:#fff;padding:4px;border-radius:4px;pointer-events:none;" />' +
        '<a id="renny-remote-link" href="#" target="_blank" rel="noopener noreferrer" style="display:block;word-break:break-all;font-size:10px;opacity:0.95;color:#8cf;margin-top:4px;pointer-events:auto;">Open controller</a>' +
        '<div id="renny-vote-overlay" style="margin-top:6px;font-size:11px;"></div>';
      document.body.appendChild(uiHost);
      loadRemoteConfig(function () {
        var url = controllerPageUrl();
        var link = document.getElementById("renny-remote-link");
        if (link) {
          link.href = url;
          link.textContent = url;
        }
        drawQr();
      });
    }
    uiHost.style.display = "block";
    uiHost.style.cssText = cornerCss(qrCorner);
    updateVoteOverlay();
    updateDebug();
  }
  function voteBarRow(label, count, pct, idx) {
    var p = Math.round(pct || 0);
    return (
      '<div class="renny-vote-bar-row" data-choice-index="' + idx + '" style="margin:4px 0;">' +
      '<div style="position:relative;background:rgba(255,255,255,0.12);border-radius:4px;height:18px;overflow:hidden;">' +
      '<div class="renny-vote-bar-fill" style="width:' + p + '%;height:100%;background:rgba(74,108,247,0.7);transition:width 0.2s;"></div>' +
      '</div>' +
      '<div style="margin-top:2px;">' + label + ' — <b>' + p + '%</b> (' + count + ')</div></div>'
    );
  }
  function updateVoteOverlay() {
    if (!uiHost) return;
    var playersEl = document.getElementById("renny-remote-players");
    if (playersEl) playersEl.textContent = "Players: " + sessionPlayers;
    var el = document.getElementById("renny-vote-overlay");
    if (!el) return;
    if (!voteState || voteState.phase === "idle") { el.innerHTML = ""; return; }
    var html = "";
    var tallies = voteState.tallies || [];
    var pcts = voteState.percentages || [];
    if (voteState.phase === "voting") {
      if (voteState.timerStarted && voteState.secondsLeft != null) {
        html += "<div>Vote closes in <b>" + Math.ceil(voteState.secondsLeft) + "s</b></div>";
      } else html += "<div>Timer starts on first vote</div>";
      voteState.choices.forEach(function (label, i) {
        html += voteBarRow(label, tallies[i] || 0, pcts[i], i);
      });
    } else if (voteState.phase === "regret") {
      html += '<div style="color:#ffcc66;font-weight:700;">Last chance: <b>' + Math.ceil(voteState.regretSecondsLeft || 0) + "s</b></div>";
      if (voteState.resultSummary) html += "<div style='margin:4px 0;'>" + voteState.resultSummary + "</div>";
      voteState.choices.forEach(function (label, i) {
        html += voteBarRow(label, tallies[i] || 0, pcts[i], i);
      });
    } else if (voteState.phase === "result") {
      if (voteState.resultSummary) {
        html += "<div style='font-weight:700;margin-bottom:4px;'>" + voteState.resultSummary + "</div>";
      } else {
        html += "<div><b>Winner:</b> " + (voteState.choices[voteState.winnerIndex] || "?") + "</div>";
      }
      voteState.choices.forEach(function (label, i) {
        html += voteBarRow(label, tallies[i] || 0, pcts[i], i);
      });
    }
    el.innerHTML = html;
  }
  function connect() {
    if (!serverOk) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    try { ws = new WebSocket(wsUrl()); } catch (e) { return; }
    ws.onopen = function () {
      ws.send(JSON.stringify({ role: "game" }));
      ensureUi();
      if (pendingDialogue) { pushDialogue(pendingDialogue); pendingDialogue = null; }
    };
    ws.onclose = function (ev) {
      dbg.close = (ev && ev.code) + (ev && ev.reason ? " " + ev.reason : "");
      console.log("[RennyRemote] ws closed", ev && ev.code, ev && ev.reason);
      ws = null;
      updateDebug();
      if (ev && ev.code === 4001) return; // replaced by a newer game tab; do not fight it
      window.setTimeout(connect, 2500);
    };
    ws.onmessage = function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        dbg.msgs++;
        dbg.last = msg.type;
        console.log("[RennyRemote] ws message", msg.type);
        updateDebug();
        if (msg.type === "session") {
          sessionPlayers = msg.playerCount || 0;
          ensureUi();
        } else if (msg.type === "vote_state") {
          voteState = msg;
          sessionPlayers = msg.playerCount != null ? msg.playerCount : sessionPlayers;
          ensureUi();
        } else if (msg.type === "pick_choice") gameEvents.push(msg);
      } catch (e) {}
    };
  }
  function sendMenuRegister(choices) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "menu_register", choices: choices }));
  }
  function sendMenuCancel() {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "menu_cancel" }));
  }
  function pushDialogue(d) {
    if (!d) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) { pendingDialogue = d; return; }
    ws.send(JSON.stringify({ type: "dialogue_update", dialogue: d }));
  }
  function isConnected() { return !!(ws && ws.readyState === WebSocket.OPEN); }
  function poll() { return gameEvents.length ? JSON.stringify(gameEvents.shift()) : "{}"; }
  function getVoteStateJSON() { return voteState ? JSON.stringify(voteState) : "null"; }
  function setQrPrefs(prefs) {
    if (prefs.corner) qrCorner = prefs.corner;
    if (typeof prefs.visible === "boolean") qrVisible = prefs.visible;
    ensureUi();
  }
  parseQrParam();
  probeServer(0);
  window.RennyRemote = {
    connect: connect,
    poll: poll,
    isConnected: isConnected,
    getVoteStateJSON: getVoteStateJSON,
    controllerUrl: controllerPageUrl,
    registerMenu: sendMenuRegister,
    cancelMenu: sendMenuCancel,
    setQrPrefs: setQrPrefs,
    pushDialogue: pushDialogue,
    _e2eRegisterMenu: sendMenuRegister,
    _e2ePushDialogue: pushDialogue,
  };
})();

