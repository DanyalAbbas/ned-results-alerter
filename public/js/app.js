(function () {
  "use strict";

  var cfg = Object.assign({ API_BASE: "", DEMO_MODE: true }, window.NED_CONFIG || {});
  var data = window.NED_DATA || { years: [], groups: [] };

  function $(id) { return document.getElementById(id); }

  var els = {
    form: $("alert-form"),
    email: $("email"),
    year: $("year"),
    discipline: $("discipline"),
    website: $("website"),
    confirm: $("confirm-btn"),
    errorBox: $("form-error"),
    errorText: $("error-text"),
    success: $("success-panel"),
    successLead: $("success-lead"),
    successEmail: $("success-email"),
    successYear: $("success-year"),
    successDiscipline: $("success-discipline"),
    ok: $("ok-btn"),
    demoNote: $("demo-note"),
    windowTitle: $("window-title"),
    statusText: $("status-text"),
    clock: $("taskbar-clock")
  };

  var TITLE_READY = "NED Result Alerter - Setup";
  var TITLE_DONE = "NED Result Alerter - Setup Complete";
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  var yearLabels = {};
  var disciplineLabels = {};
  data.years.forEach(function (y) { yearLabels[y.id] = y.label; });
  data.groups.forEach(function (g) {
    g.disciplines.forEach(function (d) { disciplineLabels[d.id] = d.label; });
  });

  /* ---------------- Build the selects from NED_DATA ---------------- */

  function populateSelects() {
    data.years.forEach(function (y) {
      var opt = document.createElement("option");
      opt.value = y.id;
      opt.textContent = y.label;
      els.year.appendChild(opt);
    });

    var placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select discipline...";
    placeholder.disabled = true;
    placeholder.selected = true;
    els.discipline.appendChild(placeholder);

    data.groups.forEach(function (g) {
      var group = document.createElement("optgroup");
      group.label = g.label;
      g.disciplines.forEach(function (d) {
        var opt = document.createElement("option");
        opt.value = d.id;
        opt.textContent = d.label;
        group.appendChild(opt);
      });
      els.discipline.appendChild(group);
    });
  }

  /* ---------------- Small UI helpers ---------------- */

  function setStatus(text) {
    els.statusText.textContent = "Status: " + text;
  }

  function showError(message) {
    els.errorText.textContent = message;
    els.errorBox.hidden = false;
  }

  function hideError() {
    els.errorBox.hidden = true;
    els.errorText.textContent = "";
  }

  function setBusy(busy) {
    els.confirm.disabled = busy;
    els.confirm.textContent = busy ? "Please wait..." : "Confirm";
    els.email.disabled = busy;
    els.year.disabled = busy;
    els.discipline.disabled = busy;
  }

  function idleStatus() {
    setStatus(cfg.DEMO_MODE ? "Ready (demo mode)" : "Ready");
  }

  function tickClock() {
    try {
      els.clock.textContent = new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "Asia/Karachi"
      }).format(new Date());
    } catch (err) {
      var d = new Date();
      els.clock.textContent = d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
    }
  }

  /* ---------------- Validation + submit ---------------- */

  function validate() {
    var email = els.email.value.trim().toLowerCase();

    if (!email) {
      return { error: "Please enter your email address.", field: els.email };
    }
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      return { error: "That email address doesn't look right. Please check it.", field: els.email };
    }
    if (!yearLabels[els.year.value]) {
      return { error: "Please choose your year.", field: els.year };
    }
    if (!disciplineLabels[els.discipline.value]) {
      return { error: "Please choose your discipline.", field: els.discipline };
    }
    return { email: email, year: els.year.value, discipline: els.discipline.value };
  }

  function saveDemoSubscription(payload) {
    try {
      var key = "ned_demo_subscriptions";
      var list = JSON.parse(localStorage.getItem(key) || "[]");
      var exists = list.some(function (x) {
        return x.email === payload.email && x.year === payload.year && x.discipline === payload.discipline;
      });
      if (!exists) {
        list.push({
          email: payload.email,
          year: payload.year,
          discipline: payload.discipline,
          createdAt: new Date().toISOString()
        });
        localStorage.setItem(key, JSON.stringify(list));
      }
      return exists;
    } catch (err) {
      return false;
    }
  }

  async function submitSubscription(payload) {
    if (cfg.DEMO_MODE) {
      await new Promise(function (resolve) { setTimeout(resolve, 650); });
      var duplicate = saveDemoSubscription(payload);
      return { demo: true, alreadySubscribed: duplicate };
    }

    var base = String(cfg.API_BASE || "").replace(/\/+$/, "");
    var res;
    try {
      res = await fetch(base + "/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      throw new Error("Could not reach the notification server. Check your connection and try again.");
    }

    var body = null;
    try { body = await res.json(); } catch (err) { /* non-JSON response */ }

    if (res.status === 409) {
      return { alreadySubscribed: true };
    }
    if (!res.ok) {
      var msg = body && (body.error || body.message || body.detail);
      throw new Error(
        typeof msg === "string" && msg
          ? msg
          : "Request failed (HTTP " + res.status + "). Please try again."
      );
    }
    return body || {};
  }

  function showSuccess(values, result) {
    els.successEmail.textContent = values.email;
    els.successYear.textContent = yearLabels[values.year];
    els.successDiscipline.textContent = disciplineLabels[values.discipline];
    els.successLead.textContent = result.alreadySubscribed
      ? "You're already on the list!"
      : "You will be notified!";
    els.demoNote.hidden = !result.demo;

    hideError();
    els.form.hidden = true;
    els.success.hidden = false;
    els.windowTitle.textContent = TITLE_DONE;
    setStatus(result.demo ? "Done (demo mode)" : "Subscribed");
    els.ok.focus();
  }

  function resetToForm() {
    els.success.hidden = true;
    els.form.hidden = false;
    els.form.reset();
    els.year.selectedIndex = 0;
    els.discipline.value = "";
    els.windowTitle.textContent = TITLE_READY;
    hideError();
    idleStatus();
    els.email.focus();
  }

  els.form.addEventListener("submit", async function (event) {
    event.preventDefault();
    hideError();

    var values = validate();
    if (values.error) {
      showError(values.error);
      values.field.focus();
      return;
    }

    setBusy(true);
    setStatus(cfg.DEMO_MODE ? "Saving (demo)..." : "Sending request...");

    try {
      var result = await submitSubscription({
        email: values.email,
        year: values.year,
        discipline: values.discipline,
        website: els.website ? els.website.value : ""
      });
      showSuccess(values, result);
    } catch (err) {
      setStatus("Error");
      showError(err && err.message ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  });

  els.ok.addEventListener("click", resetToForm);

  [els.email, els.year, els.discipline].forEach(function (el) {
    el.addEventListener("input", hideError);
    el.addEventListener("change", hideError);
  });

  /* ---------------- Boot ---------------- */

  populateSelects();
  idleStatus();
  tickClock();
  setInterval(tickClock, 10000);
})();
