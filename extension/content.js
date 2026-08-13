(function () {
  const isTopFrame = window.top === window;
  const isSpeedHelperHost = isTopFrame && !!document.querySelector('meta[name="speed-helper-host"]');
  console.log("[Speed Helper content script] loaded on", location.href, "| isTopFrame:", isTopFrame, "| isSpeedHelperHost:", isSpeedHelperHost);

  // Set to true to bring back the floating "Grab Media" button. The
  // background.js GRAB_MEDIA handler is untouched — this only controls
  // whether the button gets injected into pages.
  const SHOW_GRAB_MEDIA_BUTTON = false;

  // ============================================================
  // 1. "Grab Media" floating button — works on any site now, not
  //    just Box. Only injected in the top frame, and never on the
  //    transcriber tool's own page (that's the host, not a target).
  // ============================================================
  if (SHOW_GRAB_MEDIA_BUTTON && isTopFrame && !isSpeedHelperHost && !document.getElementById("__mediaGrabberBtn")) {
    const btn = document.createElement("button");
    btn.id = "__mediaGrabberBtn";
    btn.textContent = "⬇ Grab Media";
    btn.style.cssText =
      "position:fixed;bottom:20px;right:20px;z-index:2147483647;padding:10px 16px;" +
      "background:#2f6fed;color:#fff;border:none;border-radius:8px;font-family:sans-serif;" +
      "font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,0.35);";
    document.body.appendChild(btn);

    function findMediaUrl() {
      const video = document.querySelector("video");
      if (!video) return null;
      return video.currentSrc || video.src || null;
    }

    btn.addEventListener("click", () => {
      const url = findMediaUrl();

      if (!url) {
        alert(
          "No <video> element with a source was found on this page yet.\n\n" +
          "Make sure the video has actually started loading/playing, then click the button again."
        );
        return;
      }

      if (url.startsWith("blob:")) {
        alert(
          "This video is streamed via MediaSource (a blob: URL), which this grabber can't fetch " +
          "directly — blob: URLs only exist inside this page's memory, not as a fetchable network " +
          "resource.\n\n" +
          "Fallback options:\n" +
          "1) Use DevTools Network tab → find the underlying .mp4/.m4s/.ts segment requests → " +
          "\"Copy as cURL\" → run that in a terminal.\n" +
          "2) Use the Speed Helper feature instead (via the transcriber page) to fast-forward " +
          "background transcription rather than downloading the raw file."
        );
        return;
      }

      btn.textContent = "⏳ Fetching...";
      btn.disabled = true;

      safeSendMessage({ type: "GRAB_MEDIA", url }, (response) => {
        btn.disabled = false;

        if (!response) {
          btn.textContent = "⬇ Grab Media";
          alert(
            "No response from the extension's background script. " +
            "Open chrome://extensions, enable 'Errors' on this extension, and check for a stack trace."
          );
          return;
        }

        if (response.ok) {
          btn.textContent = "✅ Saved (" + response.sizeMB + " MB)";
          setTimeout(() => { btn.textContent = "⬇ Grab Media"; }, 4000);
        } else {
          btn.textContent = "⬇ Grab Media";
          alert(
            "Fetch failed: " + response.error + "\n\n" +
            "If this says 'Failed to fetch', the media may be blocked by the site's own CORS " +
            "headers regardless of extension permissions (some hosts explicitly reject cross-origin " +
            "reads, not just browser-enforced ones)."
          );
        }
      });
    });
  }

  // ============================================================
  // 2. Video-tab detection — lets the background worker know
  //    "a video is actively playing in this tab", so the
  //    transcriber page can find and target it.
  // ============================================================
  function getVideos() {
    return Array.from(document.querySelectorAll("video"));
  }

  function pingIfPlaying() {
    const playing = getVideos().some((v) => !v.paused && !v.ended && v.readyState > 2);
    if (playing) {
      safeSendMessage({
        type: "VIDEO_PLAYING_PING",
        title: document.title,
        url: location.href,
        frameIsTop: isTopFrame
      });
    }
  }

  // Wraps chrome.runtime.sendMessage so a stale content script left over
  // from a previous "reload extension" click (which throws "Extension
  // context invalidated") fails quietly instead of spamming the console —
  // this ping is best-effort background telemetry, not critical.
  function safeSendMessage(message, callback) {
    try {
      chrome.runtime.sendMessage(message, callback);
    } catch (e) {
      if (callback) callback(null);
    }
  }

  // Catch both the moment playback starts and ongoing playback (in case the
  // background worker's registry entry expires between checks).
  document.addEventListener("play", pingIfPlaying, true);
  setInterval(pingIfPlaying, 3000);

  // ============================================================
  // 3. Remote playback-rate control — the actual "2x speed"
  //    automation. Triggered by a message relayed from the
  //    background worker (which got it from the transcriber page).
  // ============================================================
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "GET_CURRENT_TIME") {
      const vids = getVideos();
      const vid = vids.find((v) => !v.paused) || vids[0];
      sendResponse({
        ok: true,
        currentTime: vid ? vid.currentTime : null,
        title: document.title
      });
      return true;
    }

    if (msg.type !== "APPLY_PLAYBACK_RATE") return; // let other listeners handle it

    const rate = msg.rate;

    function applyToAll() {
      let count = 0;
      getVideos().forEach((v) => {
        try {
          v.playbackRate = rate;
          count++;
        } catch (e) { /* ignore individual failures */ }
      });
      return count;
    }

    const initialCount = applyToAll();

    // Some players (Box's included) swap in a new <video> element or reset
    // playbackRate once the stream actually starts. Keep re-applying for a
    // short window to catch that, and also reapply on loadedmetadata/canplay
    // in case the element is reused but reset internally.
    const observer = new MutationObserver(applyToAll);
    observer.observe(document.documentElement, { childList: true, subtree: true });

    const reapplyEvents = ["loadedmetadata", "canplay", "play"];
    const reapplyHandler = () => applyToAll();
    reapplyEvents.forEach((evt) => document.addEventListener(evt, reapplyHandler, true));

    setTimeout(() => {
      observer.disconnect();
      reapplyEvents.forEach((evt) => document.removeEventListener(evt, reapplyHandler, true));
    }, 20000);

    sendResponse({ ok: true, videosFound: initialCount, title: document.title });
    return true;
  });

  // ============================================================
  // 4. file:// bridge — lets the transcriber page talk to this
  //    extension WITHOUT being served over http://localhost.
  //    externally_connectable (used for http/https pages) doesn't
  //    support file:// origins, so for a file:// page we relay
  //    messages via window.postMessage instead: the transcriber
  //    page posts a request, this content script (which DOES have
  //    chrome.runtime access since it's part of the extension)
  //    forwards it internally and posts the response back.
  //
  //    Only active on pages that mark themselves as the transcriber
  //    tool via <meta name="speed-helper-host">, and only listens
  //    for our own namespaced message shape.
  // ============================================================
  if (isSpeedHelperHost) {
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.__speedHelperRequest !== true) return;

      try {
        chrome.runtime.sendMessage(data.message, (response) => {
          window.postMessage({
            __speedHelperResponse: true,
            requestId: data.requestId,
            response: response || null,
            error: chrome.runtime.lastError ? chrome.runtime.lastError.message : null
          }, "*");
        });
      } catch (e) {
        // Most commonly "Extension context invalidated" — the extension was
        // reloaded (e.g. during an update) after this content script was
        // already injected into the page. Refreshing the page re-injects a
        // fresh, working content script; this is a normal dev-workflow
        // hiccup, not a real failure, so surface it as a clear message
        // rather than an uncaught console error.
        window.postMessage({
          __speedHelperResponse: true,
          requestId: data.requestId,
          response: null,
          error: "The extension was reloaded/updated since this page was opened. Refresh this page (F5) and try again. (" + e.message + ")"
        }, "*");
      }
    });

    // Let the page know a bridge-capable content script is actually present
    // (distinct from "the page tried and got no reply" — helps error messages).
    console.log("[Speed Helper content script] bridge active, announcing readiness to page.");
    window.postMessage({ __speedHelperBridgeReady: true }, "*");
  }
})();
