/* ServiceProLink customer onboarding form.
 * Served by the SPL Field Management App at a private link. The page carries a boot block (link token + signed
 * session key). Without it (opened from disk) the form is a preview: you can click through, nothing is sent. */
(function () {
  const form = document.getElementById("onboard");
  const panels = [...form.querySelectorAll(".panel")];
  const navBtns = [...document.querySelectorAll(".progress button")];
  const nextBtn = document.getElementById("nextBtn");
  const backBtn = document.getElementById("backBtn");
  const printBtn = document.getElementById("printBtn");
  const sendErr = document.getElementById("sendErr");
  let step = 0;
  let sending = false;
  let finished = false;

  let boot = null;
  try {
    const node = document.getElementById("spl-boot");
    if (node && node.textContent.trim() && !node.textContent.includes("__SPL_BOOT__")) boot = JSON.parse(node.textContent);
  } catch (e) { boot = null; }
  let sessionKey = boot ? boot.sessionKey : "";
  let sessionAt = Date.now();

  const DAYS = [
    ["mon", "Monday", false, "08:00", "17:00"],
    ["tue", "Tuesday", false, "08:00", "17:00"],
    ["wed", "Wednesday", false, "08:00", "17:00"],
    ["thu", "Thursday", false, "08:00", "17:00"],
    ["fri", "Friday", false, "08:00", "17:00"],
    ["sat", "Saturday", true, "09:00", "13:00"],
    ["sun", "Sunday", true, "09:00", "13:00"]
  ];
  const ROLES = ["Owner / admin", "Office", "Crew lead", "Crew"];
  const UNITS = [["sq ft", "per sq ft"], ["linear ft", "per linear ft"], ["each", "each"], ["hour", "per hour"]];

  /* ---------------------------------------------------------- small helpers */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    });
    (children || []).forEach((c) => node.appendChild(c));
    return node;
  }
  function field(label, input) {
    const wrap = el("div", { class: "field" }, [el("label", { text: label }), input]);
    return wrap;
  }
  function select(name, options, selected) {
    const s = el("select", { name });
    options.forEach((o) => {
      const [value, text] = Array.isArray(o) ? o : [o, o];
      const opt = el("option", { value, text });
      if (value === selected) opt.selected = true;
      s.appendChild(opt);
    });
    return s;
  }
  function val(id) { return (document.getElementById(id)?.value || "").trim(); }
  function digits(v) { return (v || "").replace(/\D/g, ""); }
  function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v || ""); }
  function isHttps(v) { return /^https:\/\/\S+\.\S+/.test(v || ""); }
  function checked(name) { return [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((i) => i.value); }
  function radio(name) { return form.querySelector(`input[name="${name}"]:checked`)?.value || ""; }
  function mark(node, ok, errId) {
    const holder = node.closest(".field") || node.closest("fieldset") || node.parentElement;
    if (holder) holder.classList.toggle("invalid", !ok);
    if (errId) {
      const err = document.getElementById(errId);
      if (err) err.style.display = ok ? "none" : "block";
    }
    return ok;
  }

  /* ---------------------------------------------------------------- hours */
  function hoursRoot() {
    const root = document.getElementById("hours");
    root.innerHTML = DAYS.map(([id, label, closed, open, close]) => `
      <div class="row" data-day="${id}">
        <span>${label}</span>
        <input type="time" name="hours_${id}_open" value="${open}" ${closed ? "disabled" : ""} aria-label="${label} open">
        <input type="time" name="hours_${id}_close" value="${close}" ${closed ? "disabled" : ""} aria-label="${label} close">
        <label><input type="checkbox" name="hours_${id}_closed" ${closed ? "checked" : ""}> Closed</label>
      </div>`).join("");
    root.addEventListener("change", (e) => {
      if (!e.target.name || !e.target.name.endsWith("_closed")) return;
      const row = e.target.closest(".row");
      row.querySelectorAll('input[type="time"]').forEach((i) => { i.disabled = e.target.checked; });
    });
  }
  function collectHours() {
    const out = {};
    DAYS.forEach(([id]) => {
      const closed = form.querySelector(`[name="hours_${id}_closed"]`).checked;
      out[id] = { closed, open: form.querySelector(`[name="hours_${id}_open"]`).value || "08:00", close: form.querySelector(`[name="hours_${id}_close"]`).value || "17:00" };
    });
    return out;
  }

  /* ----------------------------------------------------- repeating rows */
  function addCrew(name, email, role) {
    const nameIn = el("input", { type: "text", name: "crew_name", autocomplete: "name" });
    nameIn.value = name || "";
    const mailIn = el("input", { type: "email", name: "crew_email", autocomplete: "email" });
    mailIn.value = email || "";
    const row = el("div", { class: "crew-row" }, [
      field("Name", nameIn),
      field("Email", mailIn),
      field("Role", select("crew_role", ROLES, role || "Owner / admin")),
      el("button", { type: "button", class: "btn remove-crew", "aria-label": "Remove person", text: "Remove" })
    ]);
    document.getElementById("crewList").appendChild(row);
  }
  function collectCrew() {
    return [...document.querySelectorAll("#crewList .crew-row")].map((r) => ({
      name: r.querySelector('[name="crew_name"]').value.trim(),
      email: r.querySelector('[name="crew_email"]').value.trim(),
      role: r.querySelector('[name="crew_role"]').value
    })).filter((c) => c.name || c.email);
  }
  function addDiscount(name, percent, cap) {
    const n = el("input", { type: "text", name: "disc_name", maxlength: "60", placeholder: "Military / first responder" });
    n.value = name || "";
    const p = el("input", { type: "number", name: "disc_percent", min: "0", max: "100", step: "0.5", placeholder: "10" });
    p.value = percent || "";
    const c = el("input", { type: "number", name: "disc_cap", min: "0", step: "1", placeholder: "No maximum" });
    c.value = cap || "";
    document.getElementById("discountList").appendChild(el("div", { class: "row3" }, [
      field("Discount name", n), field("Percent off", p), field("Maximum $ (optional)", c),
      el("button", { type: "button", class: "btn remove-row", text: "Remove" })
    ]));
  }
  function collectDiscounts() {
    return [...document.querySelectorAll("#discountList .row3")].map((r) => ({
      name: r.querySelector('[name="disc_name"]').value.trim(),
      percent: r.querySelector('[name="disc_percent"]').value,
      cap: r.querySelector('[name="disc_cap"]').value
    })).filter((d) => d.name || d.percent);
  }
  function addItem(name, unit, price) {
    const n = el("input", { type: "text", name: "item_name", maxlength: "80", placeholder: "Garage floor coating" });
    n.value = name || "";
    const p = el("input", { type: "number", name: "item_price", min: "0", step: "0.01", placeholder: "6.50" });
    p.value = price || "";
    document.getElementById("itemList").appendChild(el("div", { class: "row3 item" }, [
      field("Job or item", n), field("Priced", select("item_unit", UNITS, unit || "sq ft")), field("Price ($)", p),
      el("button", { type: "button", class: "btn remove-row", text: "Remove" })
    ]));
  }
  function collectItems() {
    return [...document.querySelectorAll("#itemList .row3")].map((r) => ({
      name: r.querySelector('[name="item_name"]').value.trim(),
      unit: r.querySelector('[name="item_unit"]').value,
      price: r.querySelector('[name="item_price"]').value
    })).filter((i) => i.name || i.price);
  }

  /* ------------------------------------------------------ files + formats */
  function bindPreviews(input, box) {
    input.addEventListener("change", () => {
      box.innerHTML = "";
      [...input.files].forEach((f) => {
        if (f.type.startsWith("image/")) {
          const img = document.createElement("img");
          img.alt = f.name;
          img.src = URL.createObjectURL(f);
          box.appendChild(img);
        } else {
          box.appendChild(el("span", { class: "chip", text: f.name }));
        }
      });
    });
  }
  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, type: file.type, dataBase64: String(reader.result).split(",")[1] || "" });
      reader.onerror = () => reject(new Error("Couldn't read " + file.name));
      reader.readAsDataURL(file);
    });
  }
  function formatEin(node) {
    const d = node.value.replace(/\D/g, "").slice(0, 9);
    node.value = d.length > 2 ? d.slice(0, 2) + "-" + d.slice(2) : d;
  }
  function formatPhone(node) {
    const d = node.value.replace(/\D/g, "").slice(0, 10);
    if (d.length < 4) node.value = d;
    else if (d.length < 7) node.value = "(" + d.slice(0, 3) + ") " + d.slice(3);
    else node.value = "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6);
  }

  /* ----------------------------------------------------------- validation */
  const SECRET_HINT = /\b(sk|rk|pk)_(live|test)_|whsec_|\b\d{3}-\d{2}-\d{4}\b/i;
  function validateStep(i) {
    let ok = true;
    const requireEl = (id, test) => {
      const node = document.getElementById(id);
      if (!mark(node, test(node.value))) ok = false;
    };
    if (i === 0) {
      requireEl("legal_business_name", (v) => v.trim().length > 1);
      requireEl("ein", (v) => digits(v).length === 9);
      requireEl("business_structure", (v) => !!v);
      requireEl("years_in_business", (v) => v !== "" && Number(v) >= 0);
      requireEl("legal_address_line1", (v) => v.trim().length > 1);
      requireEl("legal_city", (v) => v.trim().length > 1);
      requireEl("legal_state", (v) => !!v);
      requireEl("legal_postal_code", (v) => [5, 9].includes(digits(v).length));
      const addrOk = ["legal_address_line1", "legal_city", "legal_state", "legal_postal_code"]
        .every((id) => !document.getElementById(id).closest(".field").classList.contains("invalid"));
      document.getElementById("addrErr").style.display = addrOk ? "none" : "block";
      requireEl("business_email", isEmail);
      requireEl("business_phone", (v) => digits(v).length === 10);
      const web = val("website");
      const fb = val("facebook_page_url");
      const webOk = (web && isHttps(web)) || (!web && fb && /^https?:\/\/\S+/i.test(fb));
      if (!webOk) ok = false;
      document.getElementById("webErr").style.display = webOk ? "none" : "block";
      if (document.getElementById("shop_different").checked) {
        ["shop_address_line1", "shop_city", "shop_state", "shop_postal_code"].forEach((id) => {
          const node = document.getElementById(id);
          const pass = id === "shop_postal_code" ? [5, 9].includes(digits(node.value).length) : id === "shop_state" ? !!node.value : node.value.trim().length > 1;
          if (!mark(node, pass)) ok = false;
        });
      }
    }
    if (i === 1) {
      requireEl("a2p_first_name", (v) => v.trim().length > 0);
      requireEl("a2p_last_name", (v) => v.trim().length > 0);
      requireEl("a2p_title", (v) => v.trim().length > 0);
      requireEl("a2p_email", isEmail);
      requireEl("a2p_mobile", (v) => digits(v).length === 10);
      const uses = form.querySelectorAll('input[name^="use_"]:checked');
      const mkt = radio("marketing_texts");
      const useOk = uses.length > 0 || mkt === "yes";
      if (!useOk) ok = false;
      document.getElementById("useErr").style.display = useOk ? "none" : "block";
      document.getElementById("mktErr").style.display = mkt ? "none" : "block";
      if (!mkt) ok = false;
      requireEl("opt_in_method", (v) => v.trim().length > 8);
      requireEl("sample_message_1", (v) => v.trim().length > 8);
      requireEl("sample_message_2", (v) => v.trim().length > 8);
    }
    if (i === 2) {
      const logo = document.getElementById("logo").files[0];
      const logoOk = !logo || (logo.size <= 1500000 && /^image\/(png|jpeg|webp)$/.test(logo.type));
      if (!mark(document.getElementById("logo"), logoOk)) ok = false;
      const photos = [...document.getElementById("work_photos").files];
      const photosOk = photos.length <= 6 && photos.every((f) => f.size <= 4000000 && /^image\/(png|jpeg|webp)$/.test(f.type));
      if (!mark(document.getElementById("work_photos"), photosOk)) ok = false;
    }
    if (i === 3) {
      const svcs = checked("services");
      document.getElementById("svcErr").style.display = svcs.length ? "none" : "block";
      if (!svcs.length) ok = false;
      requireEl("pricing_approach", (v) => !!v);
      const areaOk = ["service_cities", "service_zips", "service_radius_miles"].some((id) => val(id));
      if (!areaOk) ok = false;
      document.getElementById("areaErr").style.display = areaOk ? "none" : "block";
      requireEl("crew_size", (v) => Number(v) >= 1);
      const crews = collectCrew();
      const crewOk = crews.length > 0 && crews.every((c) => c.name.length > 1 && isEmail(c.email)) && crews.some((c) => c.role === "Owner / admin");
      if (!crewOk) ok = false;
      document.getElementById("crewErr").style.display = crewOk ? "none" : "block";
    }
    if (i === 4) {
      requireEl("deposit_percent", (v) => v === "" || (Number(v) >= 0 && Number(v) <= 100));
      const terms = val("estimate_terms");
      if (!mark(document.getElementById("estimate_terms"), !terms || terms.length >= 40)) ok = false;
    }
    if (i === 5) {
      const pick = radio("stripe_status");
      document.getElementById("stripeErr").style.display = pick ? "none" : "block";
      if (!pick) ok = false;
      const needMail = pick === "existing" || pick === "new";
      const mailNode = document.getElementById("stripe_email");
      if (!mark(mailNode, needMail ? isEmail(mailNode.value) : (!mailNode.value || isEmail(mailNode.value)))) ok = false;
    }
    if (i === 6) {
      requireEl("gbp_status", (v) => !!v);
      requireEl("facebook_access_status", (v) => !!v);
      const ack = document.getElementById("social_access_ack").checked;
      if (!ack) ok = false;
      document.getElementById("ackErr").style.display = ack ? "none" : "block";
    }
    if (i === 7) {
      const consents = ["consent_a2p", "consent_accuracy", "consent_use"].every((id) => document.getElementById(id).checked);
      if (!consents) ok = false;
      document.getElementById("consentErr").style.display = consents ? "none" : "block";
    }
    return ok;
  }

  /* -------------------------------------------------------------- payload */
  function payload(files) {
    const shopOn = document.getElementById("shop_different").checked;
    return {
      business: {
        legalName: val("legal_business_name"),
        dba: val("dba"),
        ein: val("ein"),
        structure: val("business_structure"),
        yearsInBusiness: val("years_in_business"),
        legalAddress: { line1: val("legal_address_line1"), line2: val("legal_address_line2"), city: val("legal_city"), state: val("legal_state"), postalCode: val("legal_postal_code") },
        shopDifferent: shopOn,
        shopAddress: shopOn ? { line1: val("shop_address_line1"), city: val("shop_city"), state: val("shop_state"), postalCode: val("shop_postal_code") } : null,
        email: val("business_email"),
        phone: val("business_phone"),
        website: val("website"),
        facebookUrl: val("facebook_page_url"),
        licenseNumber: val("license_number")
      },
      texting: {
        rep: { firstName: val("a2p_first_name"), lastName: val("a2p_last_name"), title: val("a2p_title"), email: val("a2p_email"), mobile: val("a2p_mobile") },
        useCases: {
          estimates: form.querySelector('[name="use_estimates"]').checked,
          invoices: form.querySelector('[name="use_invoices"]').checked,
          reminders: form.querySelector('[name="use_reminders"]').checked,
          onMyWay: form.querySelector('[name="use_on_my_way"]').checked
        },
        marketing: radio("marketing_texts") === "yes",
        optInMethod: val("opt_in_method"),
        sample1: val("sample_message_1"),
        sample2: val("sample_message_2")
      },
      branding: {
        primaryColor: val("color_primary"),
        secondaryColor: val("color_secondary"),
        tagline: val("tagline"),
        logo: files ? files.logo : null,
        photos: files ? files.photos : []
      },
      services: {
        list: checked("services"),
        other: val("services_other"),
        pricingApproach: val("pricing_approach"),
        pricingNotes: val("pricing_notes"),
        cities: val("service_cities"),
        zips: val("service_zips"),
        radiusMiles: val("service_radius_miles"),
        timeZone: val("time_zone"),
        hours: collectHours(),
        crewSize: val("crew_size")
      },
      crew: collectCrew(),
      prices: {
        depositPercent: val("deposit_percent"),
        discounts: collectDiscounts(),
        paymentTerms: val("payment_terms"),
        careNote: val("care_note"),
        terms: val("estimate_terms"),
        items: collectItems()
      },
      payments: { stripe: radio("stripe_status"), stripeEmail: val("stripe_email"), methods: radio("pay_methods") || "both", passFee: radio("pass_fee") || "unsure" },
      accounts: {
        bookingPreferences: val("booking_preferences"),
        leadSources: checked("lead_sources"),
        existingCrm: val("existing_crm"),
        crmNotes: val("crm_notes"),
        numbersToPort: val("numbers_to_port"),
        gbpStatus: val("gbp_status"),
        facebookAccessStatus: val("facebook_access_status"),
        socialAccessAck: document.getElementById("social_access_ack").checked
      },
      consent: {
        a2p: document.getElementById("consent_a2p").checked,
        accuracy: document.getElementById("consent_accuracy").checked,
        use: document.getElementById("consent_use").checked
      }
    };
  }

  /* --------------------------------------------------------------- review */
  function renderReview() {
    const p = payload(null);
    const logo = document.getElementById("logo").files.length ? document.getElementById("logo").files[0].name : "None";
    const photos = [...document.getElementById("work_photos").files].map((f) => f.name).join(", ") || "None";
    const hours = DAYS.map(([id, label]) => { const h = p.services.hours[id]; return h.closed ? `${label}: Closed` : `${label}: ${h.open} to ${h.close}`; }).join("; ");
    const uses = Object.entries(p.texting.useCases).filter(([, v]) => v).map(([k]) => k.replace(/([A-Z])/g, " $1").toLowerCase());
    if (p.texting.marketing) uses.push("marketing");
    const stripeText = { existing: "Has an account, wants to connect it", new: "Needs a new account", unsure: "Not sure yet", later: "Will set up later" }[p.payments.stripe] || "";
    const methodText = { both: "Card and bank transfer (ACH)", card: "Card only", ach: "Bank transfer (ACH) only" }[p.payments.methods];
    const feeText = { yes: "Customer pays it", no: "Business absorbs it", unsure: "Not sure yet (starts off)" }[p.payments.passFee];
    const dl = (rows) => "<dl>" + rows.map(([k, v]) => `<dt>${k}</dt><dd>${String(v || "None").replace(/&/g, "&amp;").replace(/</g, "&lt;")}</dd>`).join("") + "</dl>";
    const addr = (a) => [a.line1, a.line2, a.city, a.state, a.postalCode].filter(Boolean).join(", ");
    document.getElementById("review").innerHTML = `
      <section><h3>Business</h3>${dl([
        ["Legal name", p.business.legalName], ["DBA", p.business.dba], ["EIN", p.business.ein],
        ["Structure", p.business.structure], ["Years in business", p.business.yearsInBusiness],
        ["Legal address", addr(p.business.legalAddress)],
        ["Shop address", p.business.shopDifferent ? addr(p.business.shopAddress) : "Same as legal address"],
        ["Email", p.business.email], ["Phone", p.business.phone], ["Website", p.business.website], ["Facebook", p.business.facebookUrl], ["License", p.business.licenseNumber]
      ])}</section>
      <section><h3>Texting registration</h3>${dl([
        ["Authorized rep", [p.texting.rep.firstName, p.texting.rep.lastName, p.texting.rep.title].filter(Boolean).join(", ")],
        ["Rep email", p.texting.rep.email], ["Rep mobile", p.texting.rep.mobile], ["What you'll text", uses.join(", ")],
        ["How customers opt in", p.texting.optInMethod], ["Sample 1", p.texting.sample1], ["Sample 2", p.texting.sample2]
      ])}</section>
      <section><h3>Branding</h3>${dl([["Logo", logo], ["Colors", p.branding.primaryColor + " / " + p.branding.secondaryColor], ["Tagline", p.branding.tagline], ["Work photos", photos]])}</section>
      <section><h3>Services and crew</h3>${dl([
        ["Services", p.services.list.concat(p.services.other ? [p.services.other] : []).join(", ")],
        ["Pricing", [p.services.pricingApproach, p.services.pricingNotes].filter(Boolean).join(", ")],
        ["Area", [p.services.cities, p.services.zips, p.services.radiusMiles ? p.services.radiusMiles + " mile radius" : ""].filter(Boolean).join(" | ")],
        ["Time zone", p.services.timeZone], ["Hours", hours], ["Crew size", p.services.crewSize],
        ["App logins", p.crew.map((c) => `${c.name} <${c.email}> (${c.role})`).join("; ")]
      ])}</section>
      <section><h3>Prices and estimates</h3>${dl([
        ["Deposit", p.prices.depositPercent ? p.prices.depositPercent + "%" : "No default deposit"],
        ["Discounts", p.prices.discounts.map((d) => `${d.name} ${d.percent}%${d.cap ? " (max $" + d.cap + ")" : ""}`).join("; ")],
        ["Payment terms", p.prices.paymentTerms], ["After-install note", p.prices.careNote],
        ["Estimate terms", p.prices.terms ? "Your own terms (" + p.prices.terms.length + " characters)" : "Start with ServiceProLink's plain version"],
        ["Price items", p.prices.items.map((i) => `${i.name} $${i.price} ${i.unit}`).join("; ")]
      ])}</section>
      <section><h3>Payments with Stripe</h3>${dl([["Stripe", stripeText], ["Stripe email", p.payments.stripeEmail], ["Customers can pay by", methodText], ["Processing fee", feeText]])}</section>
      <section><h3>Calendar and accounts</h3>${dl([
        ["Booking", p.accounts.bookingPreferences], ["Lead sources", p.accounts.leadSources.join(", ")],
        ["Current CRM", [p.accounts.existingCrm, p.accounts.crmNotes].filter(Boolean).join(", ")],
        ["Numbers to port", p.accounts.numbersToPort], ["Google Business Profile", p.accounts.gbpStatus], ["Facebook access", p.accounts.facebookAccessStatus]
      ])}</section>`;
  }

  function showStep(n) {
    step = n;
    panels.forEach((p, i) => p.classList.toggle("active", i === n));
    navBtns.forEach((b, i) => {
      b.setAttribute("aria-current", i === n ? "step" : "false");
      b.classList.toggle("done", i < n);
    });
    backBtn.style.visibility = n === 0 ? "hidden" : "visible";
    const last = n === panels.length - 1;
    nextBtn.textContent = last ? (boot ? "Send my form" : "Finish preview") : "Continue";
    printBtn.hidden = !last;
    if (last) renderReview();
    sendErr.style.display = "none";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* --------------------------------------------------------------- sending */
  const STEP_OF = [["business", 0], ["texting", 1], ["branding", 2], ["services", 3], ["crew", 3], ["prices", 4], ["payments", 5], ["accounts", 6], ["consent", 7]];
  const ID_OF = {
    "business.legalName": "legal_business_name", "business.ein": "ein", "business.structure": "business_structure", "business.yearsInBusiness": "years_in_business",
    "business.legalAddress.line1": "legal_address_line1", "business.legalAddress.city": "legal_city", "business.legalAddress.state": "legal_state", "business.legalAddress.postalCode": "legal_postal_code",
    "business.email": "business_email", "business.phone": "business_phone", "business.website": "website",
    "texting.rep.firstName": "a2p_first_name", "texting.rep.lastName": "a2p_last_name", "texting.rep.title": "a2p_title", "texting.rep.email": "a2p_email", "texting.rep.mobile": "a2p_mobile",
    "texting.optInMethod": "opt_in_method", "texting.sample1": "sample_message_1", "texting.sample2": "sample_message_2",
    "services.pricingApproach": "pricing_approach", "services.crewSize": "crew_size", "prices.depositPercent": "deposit_percent", "prices.terms": "estimate_terms", "payments.stripeEmail": "stripe_email"
  };
  function showServerError(err) {
    const fields = (err.details && err.details.fields) || {};
    const first = Object.keys(fields)[0];
    sendErr.textContent = err.message || "We couldn't send that. Please try again.";
    sendErr.style.display = "block";
    if (first) {
      const hit = STEP_OF.find(([prefix]) => first.startsWith(prefix));
      const node = ID_OF[first] && document.getElementById(ID_OF[first]);
      if (node) mark(node, false);
      if (hit && hit[1] !== step) {
        showStep(hit[1]);
        sendErr.textContent = (fields[first] || err.message) + " (Step " + (hit[1] + 1 + ") needs a look.");
        sendErr.style.display = "block";
      }
    }
  }
  async function freshSession() {
    if (!boot) return;
    const res = await fetch("/public/intake/" + encodeURIComponent(boot.token) + "/session", { method: "POST" });
    if (res.ok) { sessionKey = (await res.json()).sessionKey; sessionAt = Date.now(); }
  }
  async function post(body) {
    return fetch("/public/intake/" + encodeURIComponent(boot.token) + "/submit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-intake-session": sessionKey },
      body: JSON.stringify(body)
    });
  }
  function thanks(result) {
    document.getElementById("onboard").hidden = true;
    document.querySelector(".progress").hidden = true;
    document.querySelector(".intro").hidden = true;
    const box = document.getElementById("thanks");
    const stripe = { existing: "When you sign in, we'll point you straight at connecting your Stripe account.", new: "When you sign in, we'll point you straight at creating your new Stripe account.", unsure: "When you sign in, you can choose to connect an account you already have or create a new one.", later: "You chose to set up payments later. A reminder stays on your home screen until you do." }[result.summary.stripe];
    document.getElementById("thanksTitle").textContent = "Got it, thank you";
    document.getElementById("thanksBody").innerHTML = "";
    const body = document.getElementById("thanksBody");
    [
      `We set up ${result.companyName} in the SPL Field Management App with everything you told us: your business details, ${result.summary.people} ${result.summary.people === 1 ? "team member" : "team members"}${result.summary.priceItems ? ", " + result.summary.priceItems + " price " + (result.summary.priceItems === 1 ? "item" : "items") : ""} and your estimate settings.`,
      result.alreadyHasLogin
        ? `You can sign in with the email and password you used when you signed up. ${stripe}`
        : `Next, we'll send your first sign-in link to ${result.ownerEmail}. ${stripe}`,
      "Your texting registration answers are saved. We'll review them, then submit them to the carriers. Watch the authorized representative's phone and email: a verification text or code can arrive, and if you get a text you need to reply YES within 24 hours.",
      `Your reference is ${result.reference}. Questions? Call (844) 484-3800 or email support@serviceprolink.io.`
    ].forEach((t) => body.appendChild(el("p", { text: t })));
    box.hidden = false;
    box.focus();
    window.scrollTo({ top: 0 });
  }
  async function finish() {
    if (sending) return;
    for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) {
      if (!validateStep(i)) { showStep(i); return; }
    }
    if (!boot) {
      sendErr.textContent = "This is a preview copy, so nothing was sent. The real form comes from your private ServiceProLink link.";
      sendErr.style.display = "block";
      return;
    }
    sending = true;
    nextBtn.disabled = true;
    nextBtn.textContent = "Sending...";
    sendErr.style.display = "none";
    try {
      const logoFile = document.getElementById("logo").files[0];
      const files = { logo: logoFile ? await readBase64(logoFile) : null, photos: await Promise.all([...document.getElementById("work_photos").files].slice(0, 6).map(readBase64)) };
      if (Date.now() - sessionAt > 3 * 3600 * 1000) await freshSession();
      let res = await post(payload(files));
      if (res.status === 401) { await freshSession(); res = await post(payload(files)); }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error((data.error && data.error.message) || "We couldn't send that. Please try again."), { details: data.error && data.error.details });
      finished = true;
      thanks(data);
    } catch (err) {
      showServerError(err);
      nextBtn.disabled = false;
      nextBtn.textContent = "Send my form";
    } finally {
      sending = false;
    }
  }

  /* ----------------------------------------------------------------- wiring */
  hoursRoot();
  addCrew("", "", "Owner / admin");
  addDiscount("", "", "");
  addItem("", "sq ft", "");
  document.getElementById("addCrew").addEventListener("click", () => addCrew("", "", "Crew"));
  document.getElementById("addDiscount").addEventListener("click", () => { if (document.querySelectorAll("#discountList .row3").length < 5) addDiscount("", "", ""); });
  document.getElementById("addItem").addEventListener("click", () => { if (document.querySelectorAll("#itemList .row3").length < 25) addItem("", "sq ft", ""); });
  document.getElementById("crewList").addEventListener("click", (e) => {
    if (e.target.classList.contains("remove-crew") && document.querySelectorAll("#crewList .crew-row").length > 1) e.target.closest(".crew-row").remove();
  });
  ["discountList", "itemList"].forEach((id) => document.getElementById(id).addEventListener("click", (e) => {
    if (e.target.classList.contains("remove-row")) e.target.closest(".row3").remove();
  }));
  document.getElementById("shop_different").addEventListener("change", (e) => { document.getElementById("shopFields").hidden = !e.target.checked; });
  form.querySelectorAll('input[name="services"]').forEach((c) => c.addEventListener("change", () => {
    const other = [...form.querySelectorAll('input[name="services"]')].some((i) => i.value === "Other" && i.checked);
    document.getElementById("servicesOtherWrap").hidden = !other;
  }));
  form.querySelectorAll('input[name="stripe_status"]').forEach((r) => r.addEventListener("change", () => {
    const pick = radio("stripe_status");
    document.getElementById("stripeEmailWrap").hidden = !(pick === "existing" || pick === "new");
    document.getElementById("stripeErr").style.display = "none";
  }));
  document.getElementById("ein").addEventListener("input", (e) => formatEin(e.target));
  ["business_phone", "a2p_mobile"].forEach((id) => document.getElementById(id).addEventListener("input", (e) => formatPhone(e.target)));
  function syncColor(pickerId, textId) {
    const p = document.getElementById(pickerId);
    const t = document.getElementById(textId);
    p.addEventListener("input", () => { t.value = p.value; });
    t.addEventListener("input", () => { if (/^#[0-9a-fA-F]{6}$/.test(t.value)) p.value = t.value; });
  }
  syncColor("color_primary_picker", "color_primary");
  syncColor("color_secondary_picker", "color_secondary");
  bindPreviews(document.getElementById("logo"), document.getElementById("logoPreview"));
  bindPreviews(document.getElementById("work_photos"), document.getElementById("photosPreview"));

  // A friendly nudge, not the safety net: the server refuses keys, card numbers and SSNs on its own.
  form.addEventListener("input", (e) => {
    const t = e.target;
    if (t && (t.tagName === "TEXTAREA" || t.type === "text") && SECRET_HINT.test(t.value)) {
      sendErr.textContent = "That looks like a key or a Social Security number. Please don't put those in this form.";
      sendErr.style.display = "block";
    }
  });

  if (boot && boot.prefill) {
    const pf = boot.prefill;
    const parts = (pf.ownerName || "").split(/\s+/).filter(Boolean);
    const set = (id, v) => { const n = document.getElementById(id); if (n && v && !n.value) n.value = v; };
    set("business_email", pf.email); set("a2p_email", pf.email);
    if (pf.phone) { set("business_phone", pf.phone); set("a2p_mobile", pf.phone); formatPhone(document.getElementById("business_phone")); formatPhone(document.getElementById("a2p_mobile")); }
    set("a2p_first_name", parts[0]); set("a2p_last_name", parts.slice(1).join(" "));
    const row = document.querySelector("#crewList .crew-row");
    if (row) { row.querySelector('[name="crew_name"]').value = pf.ownerName || ""; row.querySelector('[name="crew_email"]').value = pf.email || ""; }
    if (pf.companyName) {
      const sub = document.querySelector(".intro .lede");
      if (sub) sub.insertAdjacentElement("beforebegin", el("p", { class: "lede", style: "font-weight:600;color:#121821;margin-bottom:6px", text: "Setting up: " + pf.companyName }));
    }
  }

  nextBtn.addEventListener("click", () => {
    if (step < panels.length - 1) {
      if (!validateStep(step)) return;
      showStep(step + 1);
    } else if (!finished) {
      void finish();
    }
  });
  backBtn.addEventListener("click", () => { if (step > 0) showStep(step - 1); });
  navBtns.forEach((b) => b.addEventListener("click", () => {
    const target = Number(b.dataset.goto);
    if (target <= step) showStep(target);
    else if (validateStep(step)) showStep(target > step + 1 ? step + 1 : target);
  }));
  printBtn.addEventListener("click", () => window.print());
  form.addEventListener("submit", (e) => e.preventDefault());
  showStep(0);
})();
