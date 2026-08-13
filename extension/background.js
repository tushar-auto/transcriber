// ============================================================
// Registry of tabs currently known to be playing a <video>,
// populated by pings from content.js. Entries expire after
// STALE_MS with no fresh ping so a paused/closed tab drops off.
// ============================================================
const videoTabs = new Map(); // tabId -> { title, url, lastSeen }
const STALE_MS = 10000;

chrome.tabs.onRemoved.addListener((tabId) => videoTabs.delete(tabId));

setInterval(() => {
  const cutoff = Date.now() - STALE_MS;
  for (const [tabId, info] of videoTabs) {
    if (info.lastSeen < cutoff) videoTabs.delete(tabId);
  }
}, 5000);

// ============================================================
// Internal messages (from content.js in any tab)
// ============================================================
const SPEED_HELPER_TYPES = new Set(["PING", "LIST_VIDEO_TABS", "SET_PLAYBACK_RATE", "GET_VIDEO_TIME", "SAVE_TEXT_FILE"]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "GRAB_MEDIA") {
    handleGrabMedia(msg, sendResponse);
    return true; // async sendResponse
  }

  if (msg.type === "VIDEO_PLAYING_PING") {
    if (sender.tab && sender.tab.id != null) {
      videoTabs.set(sender.tab.id, {
        title: msg.title || sender.tab.title || "",
        url: msg.url || sender.tab.url || "",
        lastSeen: Date.now()
      });
    }
    return false; // no response needed
  }

  if (SPEED_HELPER_TYPES.has(msg.type)) {
    // Relayed internally by the file:// bridge in content.js (the
    // transcriber page can't reach externally_connectable from a
    // file:// origin, so its content-script bridge forwards here instead).
    handleSpeedHelperMessage(msg, sendResponse);
    return true;
  }
});

async function handleGrabMedia(msg, sendResponse) {
  try {
    const response = await fetch(msg.url, { credentials: "include" });
    if (!response.ok) {
      throw new Error("Server responded " + response.status + " " + response.statusText);
    }

    const contentType = response.headers.get("content-type") || "application/octet-stream";
    const buffer = await response.arrayBuffer();
    const dataUrl = "data:" + contentType + ";base64," + arrayBufferToBase64(buffer);
    const ext = guessExtension(contentType, msg.url);
    const filename = "grabbed-media-" + Date.now() + ext;

    chrome.downloads.download({ url: dataUrl, filename, saveAs: false }, (downloadId) => {
      if (chrome.runtime.lastError || !downloadId) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError ? chrome.runtime.lastError.message : "Download did not start."
        });
        return;
      }
      sendResponse({ ok: true, downloadId, sizeMB: (buffer.byteLength / (1024 * 1024)).toFixed(1) });
    });
  } catch (e) {
    sendResponse({ ok: false, error: e.message });
  }
}

function guessExtension(mime, url) {
  if (mime.includes("mp4")) return ".mp4";
  if (mime.includes("webm")) return ".webm";
  if (mime.includes("mpeg") || mime.includes("mp3")) return ".mp3";
  if (mime.includes("m4a") || mime.includes("aac")) return ".m4a";
  const match = url.match(/\.(mp4|m4a|webm|mp3|wav|ogg|mkv)(\?|$)/i);
  if (match) return "." + match[1].toLowerCase();
  return ".bin";
}

// URL.createObjectURL() isn't available in every Chrome version's extension
// service worker context (support has been inconsistent across MV3
// releases), so downloads are built as base64 data: URLs instead — plain
// strings, no browser API dependency. Chunked to avoid blowing the call
// stack on String.fromCharCode.apply for large buffers.
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// btoa() only handles Latin1, so route UTF-8 text through this to safely
// base64-encode transcripts that contain non-ASCII characters.
function b64EncodeUnicode(str) {
  return btoa(
    encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, (match, p1) => String.fromCharCode("0x" + p1))
  );
}

// ============================================================
// Shared handler for the four "Speed Helper" request types, used
// by BOTH:
//   - chrome.runtime.onMessageExternal (transcriber page served over
//     http://localhost, calling the extension directly)
//   - chrome.runtime.onMessage (transcriber page opened as a plain
//     file:// page, relayed through the content-script bridge)
// ============================================================
async function handleSpeedHelperMessage(msg, sendResponse) {
  try {
    if (msg.type === "PING") {
      sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
      return;
    }

    if (msg.type === "LIST_VIDEO_TABS") {
      const cutoff = Date.now() - STALE_MS;
      const list = [];
      for (const [tabId, info] of videoTabs) {
        if (info.lastSeen < cutoff) continue;
        list.push({ tabId, title: info.title, url: info.url });
      }
      // Most-recently-seen first, so the likely intended tab surfaces first.
      list.sort((a, b) => videoTabs.get(b.tabId).lastSeen - videoTabs.get(a.tabId).lastSeen);
      sendResponse({ ok: true, tabs: list });
      return;
    }

    if (msg.type === "SET_PLAYBACK_RATE") {
      const tabId = msg.tabId;
      const rate = msg.rate;
      if (!tabId) {
        sendResponse({ ok: false, error: "No tabId provided. Call LIST_VIDEO_TABS first and pass one back." });
        return;
      }
      if (!rate || rate <= 0) {
        sendResponse({ ok: false, error: "Invalid rate: " + rate });
        return;
      }
      chrome.tabs.sendMessage(tabId, { type: "APPLY_PLAYBACK_RATE", rate }, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: "Couldn't reach that tab (it may have navigated or closed): " + chrome.runtime.lastError.message
          });
        } else {
          sendResponse({ ok: true, result: resp });
        }
      });
      return;
    }

    if (msg.type === "GET_VIDEO_TIME") {
      const tabId = msg.tabId;
      if (!tabId) {
        sendResponse({ ok: false, error: "No tabId provided. Call LIST_VIDEO_TABS first and pass one back." });
        return;
      }
      chrome.tabs.sendMessage(tabId, { type: "GET_CURRENT_TIME" }, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: "Couldn't reach that tab (it may have navigated or closed): " + chrome.runtime.lastError.message
          });
        } else if (resp && typeof resp.currentTime === "number") {
          sendResponse({ ok: true, currentTime: resp.currentTime, title: resp.title });
        } else {
          sendResponse({ ok: false, error: "No video found on that tab." });
        }
      });
      return;
    }

    if (msg.type === "SAVE_TEXT_FILE") {
      const { filename, text } = msg;
      if (!filename || typeof text !== "string") {
        sendResponse({ ok: false, error: "Missing filename or text." });
        return;
      }
      const dataUrl = "data:text/plain;charset=utf-8;base64," + b64EncodeUnicode(text);
      chrome.downloads.download({ url: dataUrl, filename, saveAs: false }, (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          sendResponse({
            ok: false,
            error: chrome.runtime.lastError ? chrome.runtime.lastError.message : "Download did not start."
          });
          return;
        }
        sendResponse({ ok: true, downloadId });
      });
      return;
    }

    sendResponse({ ok: false, error: "Unknown message type: " + msg.type });
  } catch (e) {
    sendResponse({ ok: false, error: e.message });
  }
}

// ============================================================
// External messages (from the Tab Audio Transcriber page, when
// served over http://localhost, via
// chrome.runtime.sendMessage(EXTENSION_ID, ...)). Not reachable
// from a file:// page — see the content-script bridge for that case.
// ============================================================
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  handleSpeedHelperMessage(msg, sendResponse);
  return true; // keep the channel open for the async work above
});
