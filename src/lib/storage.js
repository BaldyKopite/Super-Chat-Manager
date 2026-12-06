/*
 * Thin wrapper over chrome.storage.local. One key per video keeps writes small
 * and lets the popup list videos without loading every entry.
 */
(function (root) {
  'use strict';
  const PREFIX = 'scm:video:';
  const key = (videoId) => PREFIX + videoId;

  async function loadVideo(videoId) {
    const res = await chrome.storage.local.get(key(videoId));
    return res[key(videoId)] || { videoId, title: '', updatedAt: 0, entries: [] };
  }

  async function saveVideo(video) {
    video.updatedAt = Date.now();
    await chrome.storage.local.set({ [key(video.videoId)]: video });
  }

  /** Read-merge-write. Serialised per page so concurrent flushes cannot drop entries. */
  let queue = Promise.resolve();
  function addEntries(videoId, entries, title) {
    queue = queue.then(async () => {
      const video = await loadVideo(videoId);
      video.entries = root.SCM.mergeEntries(video.entries, entries);
      if (title) video.title = title;
      await saveVideo(video);
    }).catch((err) => console.warn('[Super Chat Manager] save failed', err));
    return queue;
  }

  async function setTitle(videoId, title) {
    if (!title) return;
    const video = await loadVideo(videoId);
    if (video.title === title) return;
    video.title = title;
    await saveVideo(video);
  }

  async function listVideos() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith(PREFIX))
      .map(([, v]) => v)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function deleteVideo(videoId) {
    await chrome.storage.local.remove(key(videoId));
  }

  root.SCMStorage = { loadVideo, saveVideo, addEntries, setTitle, listVideos, deleteVideo };
})(globalThis);
