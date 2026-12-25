const app = document.getElementById("app");
const show = (id) => app.replaceChildren(document.getElementById(id).content.cloneNode(true));
const $ = (selector) => app.querySelector(selector);

// Contacts live only in this browser. The label is the verifier's own, never the self-declared name.
const contacts = {
  all: () => { try { return JSON.parse(localStorage.getItem("contacts")) ?? []; } catch { return []; } },
  save: (list) => localStorage.setItem("contacts", JSON.stringify(list)),
};

async function api(path, { body, token } = {}) {
  const response = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ error: "The server did not answer properly" }));
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function onSubmit(form, handler) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button"), error = form.querySelector(".error");
    button.disabled = true; error.textContent = "";
    try { await handler(Object.fromEntries(new FormData(form))); }
    catch (e) { error.textContent = e.message; }
    finally { button.disabled = false; }
  });
}

function home() {
  show("t-home");
  const list = contacts.all();
  const select = $("select");
  select.append(...(list.length ? list.map((c) => new Option(c.label, c.id)) : [new Option("Add a contact first", "")]));
  $("#ask button").disabled = !list.length;
  $("#add").open = !list.length;
  $("#contacts").append(...list.map((c) => {
    const item = document.createElement("li"), remove = document.createElement("button");
    remove.textContent = "Remove"; remove.className = "plain"; remove.type = "button";
    remove.onclick = () => { contacts.save(contacts.all().filter((x) => x.id !== c.id)); home(); };
    item.append(c.label, remove);
    return item;
  }));
  onSubmit($("#ask"), async ({ contact, purpose }) => {
    const label = contacts.all().find((c) => c.id === contact).label;
    const check = await api("checks", { body: { memberId: contact, purpose } });
    watch({ ...check, label, purpose });
  });
  onSubmit($("#add form"), async ({ code, label }) => {
    const id = code.toUpperCase().replace(/[^0-9A-Z]/g, "");
    await api("contacts", { body: { memberId: id } });
    contacts.save([...contacts.all().filter((c) => c.id !== id), { id, label: label.trim() }]);
    home();
  });
}

const VERDICTS = {
  pending: () => ["Waiting for them to open it", "Do not act on the request yet."],
  started: () => ["Checking pulse and gestures", "This takes about half a minute."],
  verified: (c) => [`This is ${c.label}`, `Signed just now for: “${c.purpose}”`],
  rejected: (c, s) => ["Not verified", `${s.reason}. Do not act on the request.`],
  expired: () => ["No answer in time", "Do not act on the request. Call them on a number you already know."],
};

async function watch(check) {
  show("t-check");
  const link = `${location.origin}/c/${check.checkId}`;
  $(".who").textContent = `${check.label} · “${check.purpose}”`;
  $(".name").textContent = check.label;
  $(".code").textContent = check.checkId.replace(/(.{5})/, "$1 ");
  const qr = qrcode(0, "M");
  qr.addData(link); qr.make();
  $(".qr").innerHTML = qr.createSvgTag({ scalable: true, margin: 0, title: "Link to this check" });
  $(".copy").onclick = async (e) => { await navigator.clipboard.writeText(link); e.target.textContent = "Copied"; };

  let last;
  for (;;) {
    try {
      const s = await api(`checks/${check.checkId}`, { token: check.verifierToken });
      if (s.status !== last) {
        last = s.status;
        const [title, detail] = VERDICTS[s.status](check, s);
        $(".verdict").textContent = title;
        $(".detail").textContent = detail;
        $(".scope").textContent = s.status === "verified"
          ? "This confirms the person holding the enrolled iPhone and the text above. It does not analyse the video you see on another app."
          : "";
        document.body.className = s.status;
      }
      if (!["pending", "started"].includes(s.status)) return;
    } catch (e) {
      $(".detail").textContent = e.status ? e.message : "Connection lost. Retrying…";
      if (e.status) { $(".verdict").textContent = "Not verified"; document.body.className = "rejected"; return; }
      last = undefined;
    }
    await new Promise((r) => setTimeout(r, 1500));
    if (!app.querySelector(".check")) return;
  }
}

const match = location.pathname.match(/^\/c\/([0-9A-Z]{10})$/);
if (match) {
  show("t-open");
  $(".button").href = `realbeat://check/${match[1]}`;
  $(".code").textContent = match[1].replace(/(.{5})/, "$1 ");
} else home();
