/*
 * Thin wrapper over chrome.storage.local. One key per video keeps writes
 * small; a separate status key per video records whether a chat frame is
 * currently watching that stream.
 */
(function (root) {
  'use strict';
  const PREFIX = 'scm:video:';
  const STATUS_PREFIX = 'scm:status:';
  const key = (videoId) => PREFIX + videoId;
  const statusKey = (videoId) => STATUS_PREFIX + videoId;

  async function loadVideo(videoId) {
    const res = await chrome.storage.local.get(key(videoId));
    return res[key(videoId)] || { videoId, title: '', updatedAt: 0, entries: [] };
  }

  async function saveVideo(video) {
    video.updatedAt = Date.now();
    await chrome.storage.local.set({ [key(video.videoId)]: video });
  }

  // Serialise read-merge-write per page, and across YouTube tabs (embedded
  // chat + popout chat share an origin, so Web Locks can coordinate them).
  let queue = Promise.resolve();
  function addEntries(videoId, entries, title) {
    const write = async () => {
      const video = await loadVideo(videoId);
      video.entries = root.SCM.mergeEntries(video.entries, entries);
      if (title) video.title = title;
      await saveVideo(video);
    };
    queue = queue.then(() =>
      navigator.locks && navigator.locks.request
        ? navigator.locks.request('scm:' + videoId, write)
        : write()
    ).catch((err) => console.warn('[Super Chat Manager] save failed', err));
    return queue;
  }

  async function setTitle(videoId, title) {
    if (!title) return;
    const video = await loadVideo(videoId);
    if (video.title === title) return;
    video.title = title;
    await saveVideo(video);
  }

  async function setStatus(videoId, status) {
    try {
      await chrome.storage.local.set({ [statusKey(videoId)]: { videoId, ...status } });
    } catch (_) { /* status is best-effort; entries matter more */ }
  }

  async function loadStatus(videoId) {
    if (!videoId) return null;
    const res = await chrome.storage.local.get(statusKey(videoId));
    return res[statusKey(videoId)] || null;
  }

  async function listVideos() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith(PREFIX))
      .map(([, v]) => v)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function deleteVideo(videoId) {
    await chrome.storage.local.remove([key(videoId), statusKey(videoId)]);
  }

  /** Bytes in use vs the chrome.storage.local quota, for a popup warning. */
  async function usage() {
    try {
      const bytes = await chrome.storage.local.getBytesInUse(null);
      return { bytes, quota: chrome.storage.local.QUOTA_BYTES || 0 };
    } catch (_) {
      return { bytes: 0, quota: 0 };
    }
  }

  root.SCMStorage = { loadVideo, saveVideo, addEntries, setTitle, setStatus, loadStatus, listVideos, deleteVideo, usage };
})(globalThis);
