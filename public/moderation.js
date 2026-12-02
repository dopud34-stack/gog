"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const platform = window.GKPlatform || { apiUrl: (p) => p };
  const reportScreen = $("reportScreen");
  const adminScreen = $("adminScreen");
  let reportTarget = null;

  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    const token = window.GKAccount?.token;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(platform.apiUrl(path), {
      credentials: "include",
      ...options,
      headers,
    });
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || "Request failed.");
    return body;
  }

  function syncAdmin() {
    $("adminToolsButton").classList.toggle("hide", !window.GKAccount?.user?.isAdmin);
  }

  function openReport(userId, username) {
    if (!window.GKAccount?.requireLogin()) return;
    reportTarget = Number(userId);
    $("reportTargetName").textContent = username || "player";
    $("reportDetails").value = "";
    $("reportMessage").textContent = "";
    reportScreen.classList.remove("hide");
  }

  function closeReport() {
    reportTarget = null;
    reportScreen.classList.add("hide");
  }

  async function loadReports() {
    $("adminMessage").textContent = "Loading…";
    try {
      const body = await api("/api/admin/reports");
      renderReports(body.reports || []);
      $("adminMessage").textContent = `${body.reports?.length || 0} report(s)`;
    } catch (error) {
      $("adminMessage").textContent = error.message;
    }
  }

  function actionButton(label, handler, alt = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `go small${alt ? " alt" : ""}`;
    button.textContent = label;
    button.addEventListener("click", handler);
    return button;
  }

  function renderReports(reports) {
    const list = $("adminReportList");
    list.replaceChildren();
    if (!reports.length) {
      const empty = document.createElement("p");
      empty.textContent = "No reports yet.";
      list.appendChild(empty);
      return;
    }
    for (const report of reports) {
      const card = document.createElement("article");
      card.className = `admin-report ${report.status === "open" ? "open" : "resolved"}`;
      const head = document.createElement("div");
      const title = document.createElement("b");
      title.textContent = `${report.reported_username} · ${String(report.category).replaceAll("_", " ")}`;
      const meta = document.createElement("span");
      meta.textContent = `Reported by ${report.reporter_username} · ${new Date(report.created_at).toLocaleString()} · ${report.status}`;
      head.append(title, meta);
      const details = document.createElement("p");
      details.textContent = report.details;
      const actions = document.createElement("div");
      if (report.reported_banned_at) {
        actions.appendChild(actionButton("UNBAN", async () => {
          await api(`/api/admin/users/${report.reported_id}/ban`, { method: "DELETE" });
          await loadReports();
        }, true));
      } else {
        actions.appendChild(actionButton("BAN PLAYER", async () => {
          const reason = prompt("Ban reason (3–200 characters):", `Report #${report.id}: ${report.category}`);
          if (!reason) return;
          try {
            await api(`/api/admin/users/${report.reported_id}/ban`, {
              method: "POST",
              body: JSON.stringify({ reason }),
            });
            await loadReports();
          } catch (error) { $("adminMessage").textContent = error.message; }
        }));
      }
      if (report.status === "open")
        actions.appendChild(actionButton("RESOLVE", async () => {
          await api(`/api/admin/reports/${report.id}/resolve`, { method: "POST", body: "{}" });
          await loadReports();
        }, true));
      card.append(head, details, actions);
      list.appendChild(card);
    }
  }

  $("reportForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await api("/api/reports", {
        method: "POST",
        body: JSON.stringify({
          targetUserId: reportTarget,
          category: $("reportCategory").value,
          details: $("reportDetails").value.trim(),
        }),
      });
      $("reportMessage").textContent = "Report submitted. Thank you.";
      setTimeout(closeReport, 1200);
    } catch (error) {
      $("reportMessage").textContent = error.message;
    } finally { submit.disabled = false; }
  });
  $("reportClose").addEventListener("click", closeReport);
  $("adminToolsButton").addEventListener("click", () => {
    if (!window.GKAccount?.user?.isAdmin) return;
    adminScreen.classList.remove("hide");
    loadReports();
  });
  $("adminClose").addEventListener("click", () => adminScreen.classList.add("hide"));
  $("adminRefresh").addEventListener("click", loadReports);
  addEventListener("gk:account-changed", syncAdmin);

  window.GKModeration = {
    openReport,
    syncAdmin,
    showBanned(reason) {
      adminScreen.classList.add("hide");
      closeReport();
      alert(`This account has been banned.${reason ? `\nReason: ${reason}` : ""}`);
    },
  };
  syncAdmin();
})();
