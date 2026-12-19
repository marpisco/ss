// Dashboard upload. Each file goes as a raw body to the upload endpoint, with the CSRF token in a header.
// When protection is asked for, the file is stored straight in the private bucket and then protected by a form
// POST, so a password only ever travels in a request body, never in a header or a URL.
(() => {
  "use strict";
  const form = document.getElementById("ss-upload");
  const results = document.getElementById("ss-upload-results");
  if (!form || !results) return;
  form.hidden = false;

  const input = form.querySelector("#f-files");
  const drop = form.querySelector(".ss-drop");
  const chosen = form.querySelector(".ss-drop-chosen");
  const submit = form.querySelector("button[type=submit]");
  const field = (name) => form.elements.namedItem(name);
  const csrf = field("csrf").value;
  const maxBytes = Number(form.dataset.maxBytes);
  const defaultHint = chosen.textContent;
  let files = [];

  const UPLOAD_ERRORS = {
    too_large: "too large, the limit is 100 MiB",
    empty_file: "the file is empty",
    signed_out: "signed out, sign in again",
    refused: "refused, reload the page and try again",
  };

  function setFiles(list) {
    files = Array.from(list);
    chosen.textContent = files.length === 0 ? defaultHint
      : files.length === 1 ? files[0].name : `${files.length} files selected`;
  }

  input.addEventListener("change", () => setFiles(input.files));
  for (const type of ["dragenter", "dragover"]) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add("is-over"); });
  }
  drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("is-over");
    if (e.dataTransfer && e.dataTransfer.files.length) setFiles(e.dataTransfer.files);
  });
  // a file dropped next to the zone must not navigate away from the page
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());

  function showProblem(message) {
    let box = form.querySelector(".ss-upload-problem");
    if (!message) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement("div");
      box.className = "d-notice d-notice--error ss-upload-problem";
      box.setAttribute("role", "alert");
      form.prepend(box);
    }
    box.textContent = message;
  }

  /** Same rules as the server; the server checks again. */
  function readProtection() {
    const password = field("password").value;
    const confirm = field("password_confirm").value;
    const limit = field("max_views").value.trim();
    if (password.length > 1024) return { problem: "that password is too long" };
    if (password !== confirm) return { problem: "the two passwords do not match" };
    if (limit !== "" && (!/^\d+$/.test(limit) || Number(limit) < 1)) {
      return { problem: "the view limit must be a whole number of 1 or more" };
    }
    return { password, confirm, limit, protect: password !== "" || limit !== "" };
  }

  function resultRow(file) {
    const li = document.createElement("li");
    li.className = "ss-result";
    const head = document.createElement("div");
    head.className = "ss-result-head";
    const name = document.createElement("span");
    name.className = "ss-result-name";
    name.textContent = file.name;
    const status = document.createElement("span");
    status.className = "ss-meta ss-result-status";
    status.textContent = "waiting";
    head.append(name, status);
    const progress = document.createElement("progress");
    progress.max = 100;
    progress.value = 0;
    li.append(head, progress);
    results.prepend(li);
    return {
      status(text, kind) {
        status.textContent = text;
        if (kind) li.dataset.state = kind;
      },
      progress(pct) { progress.value = pct; },
      done(url, editHref) {
        progress.remove();
        const row = document.createElement("div");
        row.className = "d-row ss-result-link";
        const link = document.createElement("input");
        link.className = "d-input";
        link.readOnly = true;
        link.value = url;
        link.setAttribute("aria-label", `share link for ${file.name}`);
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "d-btn d-btn--ghost";
        copy.textContent = "copy";
        copy.addEventListener("click", () => copyText(link, copy));
        const edit = document.createElement("a");
        edit.className = "d-btn d-btn--ghost";
        edit.href = editHref;
        edit.textContent = "edit";
        row.append(link, copy, edit);
        li.append(row);
      },
      fail() { progress.remove(); },
    };
  }

  function copyText(inputEl, button) {
    const flash = (text) => {
      button.textContent = text;
      setTimeout(() => { button.textContent = "copy"; }, 1500);
    };
    if (navigator.clipboard) {
      navigator.clipboard.writeText(inputEl.value).then(() => flash("copied"), () => flash("copy failed"));
      return;
    }
    inputEl.select();
    flash(document.execCommand("copy") ? "copied" : "copy failed");
  }

  function sendFile(file, protect, onProgress) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/dashboard/upload");
      xhr.setRequestHeader("x-csrf-token", csrf);
      xhr.setRequestHeader("x-filename", encodeURIComponent(file.name));
      if (protect) xhr.setRequestHeader("x-protected", "1");
      xhr.responseType = "json";
      xhr.upload.addEventListener("progress", (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); });
      xhr.addEventListener("load", () => resolve({ status: xhr.status, body: xhr.response || {} }));
      xhr.addEventListener("error", () => resolve({ status: 0, body: {} }));
      xhr.send(file);
    });
  }

  async function protectFile(name, p) {
    const body = new URLSearchParams({ csrf, password: p.password, password_confirm: p.confirm, max_views: p.limit });
    try {
      const res = await fetch(`/dashboard/files/${encodeURIComponent(name)}/protect`, { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      return res.ok ? { ok: true, access: data.access } : { ok: false, error: data.error || "the request failed" };
    } catch {
      return { ok: false, error: "the network request failed" };
    }
  }

  async function uploadOne(file, p) {
    const row = resultRow(file);
    if (file.size > maxBytes) { row.fail(); row.status(UPLOAD_ERRORS.too_large, "error"); return; }
    if (file.size === 0) { row.fail(); row.status(UPLOAD_ERRORS.empty_file, "error"); return; }
    row.status("uploading 0%");
    const res = await sendFile(file, p.protect, (pct) => { row.progress(pct); row.status(`uploading ${pct}%`); });
    if (res.status !== 200 || !res.body.name) {
      row.fail();
      row.status(UPLOAD_ERRORS[res.body.error] || "upload failed, try again", "error");
      return;
    }
    const editHref = `/dashboard/files/${encodeURIComponent(res.body.name)}`;
    if (!p.protect) {
      row.done(res.body.url, editHref);
      row.status("done · public", "ok");
      return;
    }
    row.status("protecting");
    const prot = await protectFile(res.body.name, p);
    row.done(res.body.url, editHref);
    if (prot.ok) row.status(`done · ${prot.access}`, "ok");
    else row.status(`uploaded, but ${prot.error}. the file stays private: set the protection with edit`, "error");
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (files.length === 0) { showProblem("choose at least one file"); return; }
    const p = readProtection();
    if (p.problem) { showProblem(p.problem); return; }
    showProblem("");
    const batch = files;
    submit.disabled = true;
    // the inputs are cleared now so the password does not stay on the page
    form.reset();
    setFiles([]);
    try {
      for (const file of batch) await uploadOne(file, p);
    } finally {
      submit.disabled = false;
    }
  });
})();
