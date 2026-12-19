// The page's own logic. core.js is built from the project's source
// (src/scoring, src/conversation, src/kb, test/cases) and is not edited here.
import {
  checkBudget,
  emptyExtraction,
  EXTRACTION,
  extractFromTranscript,
  FALLBACK_FIELD_OPTIONS as LISTS,
  JUNK_REASONS,
  loadInventory,
  QUALIFICATION_CASES as CASES,
  readAmount,
  scoreExtraction,
} from "./core.js";

const inventory = loadInventory();
const $ = (id) => document.getElementById(id);
const OWN = "own";
const OTHER_AREA = "__other";
const DROPDOWNS = ["buyOrRent", "purpose", "unitType", "timeline", "paymentMethod"];
const FIVE = [
  ["purpose", "Purpose"],
  ["area", "Area"],
  ["unitType", "Unit type"],
  ["timeline", "Timeline"],
  ["budgetEgp", "Budget"],
];
const JUNK_WORDS = {
  abusive: "Abuse, with no real inquiry",
  broker_or_competitor: "A broker or competitor",
  wrong_number: "Wrong number",
  not_a_property_inquiry: "Not about a property",
};
const BUDGETS_TO_TRY = ["٥ مليون", "٣ ونص مليون", "٦٬٥٠٠٬٠٠٠", "من ٥ ل ٧ مليون", "800k", "مقدم ٥٠٠ ألف", "خمسة مليون"];
const egp = (amount) => `EGP ${Math.round(amount).toLocaleString("en-US")}`;

// Everything the page remembers. Plain data, so it survives a new version of the page.
let state = {
  caseId: CASES[0].id,
  own: [], // the buyer's messages in "write your own"
  answer: emptyExtraction(),
  budgetText: "",
  aiBudget: null, // the figure that came with the answers, used when the words alone are not clear
  phoneValid: true,
  wentSilent: false,
  source: "expected", // expected | edited | claude
  aiStatus: "",
  aiBad: false,
};

const currentCase = () => CASES.find((c) => c.id === state.caseId) ?? null;
const transcript = () =>
  currentCase()?.transcript ?? [CASES[0].transcript[0], ...state.own.map((text) => ({ from: "buyer", text }))];

function loadCase(id) {
  state.caseId = id;
  const c = currentCase();
  state.answer = { ...emptyExtraction(), ...(c?.answer ?? {}) };
  state.budgetText = c?.budgetQuote ?? "";
  state.aiBudget = state.answer.budgetEgp;
  state.phoneValid = true;
  state.wentSilent = Boolean(c?.wentSilent);
  state.source = "expected";
  state.aiStatus = "";
  state.aiBad = false;
}

// --- The budget, read from the buyer's words by the project's own code ---

function readBudget() {
  const text = state.budgetText.trim();
  const renting = state.answer.buyOrRent === "Rent";
  const range = renting ? EXTRACTION.plausibleBudget.rent : EXTRACTION.plausibleBudget.buy;
  const kind = renting ? "a monthly rent" : "a purchase";
  if (text === "") {
    return state.aiBudget === null
      ? { value: null, hint: "No budget given." }
      : { value: state.aiBudget, hint: `${egp(state.aiBudget)}, read from the conversation.` };
  }
  const reading = readAmount(text);
  if (reading.kind === "unclear" || reading.kind === "none") {
    const why =
      reading.kind === "none"
        ? "There is no figure in these words."
        : "These words need the AI model: an amount in words, a down payment, or two figures.";
    return state.aiBudget === null
      ? { value: null, hint: `${why} No budget is recorded.` }
      : { value: state.aiBudget, hint: `${why} Figure in use: ${egp(state.aiBudget)}.` };
  }
  const typed = reading.kind === "bare" ? reading.number : reading.value;
  const checked = checkBudget(typed, text, range);
  if (checked.value === null) {
    return { value: null, hint: `${egp(typed)} is not a plausible budget for ${kind}, so it is left blank.` };
  }
  if (reading.kind === "range") return { value: checked.value, hint: `A range. The upper end counts: ${egp(checked.value)}.` };
  if (reading.kind === "bare" && checked.value !== typed) {
    return { value: checked.value, hint: `A number with no unit. Taken as ${egp(checked.value)}, the only size that fits ${kind}.` };
  }
  return { value: checked.value, hint: `Read as ${egp(checked.value)}.` };
}

// --- Drawing ---

function fill(select, values, blank) {
  select.replaceChildren(new Option(blank, ""), ...values.map(([value, label]) => new Option(label, value)));
}

function buildControls() {
  $("case").replaceChildren(
    ...CASES.map((c, i) => new Option(`${i + 1}. ${c.about}`, c.id)),
    new Option("Write your own conversation", OWN),
  );
  for (const field of DROPDOWNS) fill($(field), LISTS[field].map((v) => [v, v]), "Not said yet");
  fill($("area"), [...LISTS.area.map((v) => [v, v]), [OTHER_AREA, "An area you do not cover"]], "Not said yet");
  $("junkReason").replaceChildren(...JUNK_REASONS.map((reason) => new Option(JUNK_WORDS[reason], reason)));
  $("tries").replaceChildren(
    ...BUDGETS_TO_TRY.map((words) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = words;
      button.dir = "auto";
      button.addEventListener("click", () => {
        state.budgetText = words;
        state.aiBudget = null;
        edited();
      });
      return button;
    }),
  );
}

function drawChat() {
  const chat = $("chat");
  chat.replaceChildren(
    ...transcript().map((message) => {
      const bubble = document.createElement("div");
      bubble.className = `bubble ${message.from}`;
      bubble.dir = "auto";
      const who = document.createElement("span");
      who.className = "who";
      who.dir = "ltr";
      who.textContent = message.from === "bot" ? "Bot" : "Buyer";
      bubble.append(who, message.text);
      return bubble;
    }),
  );
  chat.scrollTop = chat.scrollHeight;
}

function draw() {
  const c = currentCase();
  const own = state.caseId === OWN;
  $("case").value = state.caseId;
  $("about").textContent = own
    ? "Type what a buyer might send. After each message Claude reads the whole conversation and fills in the answers."
    : `What this one shows: ${c.about}.`;
  $("compose").hidden = !own;
  $("reset").textContent = own ? "Start over" : "Put the expected answers back";
  drawChat();

  const a = state.answer;
  for (const field of DROPDOWNS) $(field).value = a[field] ?? "";
  $("area").value = a.area ?? (a.otherArea ? OTHER_AREA : "");
  if ($("budget").value !== state.budgetText) $("budget").value = state.budgetText;
  $("wantsHuman").checked = a.wantsHuman;
  $("optedOut").checked = a.optedOut;
  $("isJunk").checked = a.isJunk;
  $("wentSilent").checked = state.wentSilent;
  $("badPhone").checked = !state.phoneValid;
  $("junk-field").hidden = !a.isJunk;
  $("junkReason").value = a.junkReason ?? "not_a_property_inquiry";

  const budget = readBudget();
  a.budgetEgp = budget.value;
  $("budget-hint").textContent = budget.hint;

  $("source").textContent =
    state.source === "claude"
      ? "As Claude read them just now, after the project's checks."
      : state.source === "edited"
        ? "Changed by you."
        : own
          ? "Nothing read yet."
          : "The expected reading for this conversation, written by hand for the tests.";
  $("ai-status").textContent = state.aiStatus;
  $("ai-status").classList.toggle("bad", state.aiBad);

  // The score comes from the project's scoreLead, unchanged.
  const result = scoreExtraction(a, { phoneValid: state.phoneValid, wentSilent: state.wentSilent }, inventory);
  $("score").dataset.score = result.score;
  $("badge").textContent = result.score;
  $("five").replaceChildren(
    ...FIVE.map(([field, label]) => {
      const item = document.createElement("li");
      const known = a[field] !== null;
      item.className = known ? "in" : "";
      item.textContent = known ? `${label} ✓` : label;
      return item;
    }),
  );
  $("reasons").replaceChildren(
    ...result.reasons.map((reason) => {
      const item = document.createElement("li");
      item.textContent = reason;
      return item;
    }),
  );
  $("floor").textContent = result.floor
    ? `Cheapest match in the knowledge base: ${result.floor.label}, from ${egp(result.floor.price)} (matched on ${result.floor.basis}).`
    : "Nothing in the knowledge base to compare the budget with.";
}

function edited() {
  state.source = "edited";
  state.aiStatus = "";
  state.aiBad = false;
  draw();
}

// --- Reading a conversation with Claude, through the project's own extraction code ---

let sample = null;
let busy = false;

/** Stands where the Anthropic API client stands in the app: same request in, same kind of message out. */
const pageModel = {
  messages: {
    async create(body) {
      const prompt = [
        body.system,
        "",
        body.messages[0].content,
        "",
        "Reply with one JSON object and nothing else. It must match this JSON Schema, with every property present:",
        JSON.stringify(body.output_config.format.schema),
      ].join("\n");
      const value = await sample.json(prompt, { cache: false });
      return {
        stop_reason: "end_turn",
        stop_details: null,
        content: [{ type: "text", text: JSON.stringify(value) }],
        usage: { input_tokens: 0, output_tokens: 0 },
      };
    },
  },
};

function differences(read, c) {
  const expected = { ...emptyExtraction(), ...c.answer };
  const skip = new Set(["confidence", ...(c.flexible ?? [])]);
  return Object.keys(expected)
    .filter((field) => !skip.has(field) && expected[field] !== read[field])
    .map((field) => `${field} (expected ${expected[field] ?? "blank"}, read ${read[field] ?? "blank"})`);
}

async function readWithClaude() {
  if (busy || !sample) return;
  if (!transcript().some((m) => m.from === "buyer")) {
    state.aiStatus = "There is no buyer message to read yet.";
    draw();
    return;
  }
  busy = true;
  $("read").disabled = true;
  $("send").disabled = true;
  state.aiStatus = "Claude is reading the conversation…";
  state.aiBad = false;
  draw();
  try {
    const c = currentCase();
    const result = await extractFromTranscript({
      client: pageModel,
      model: "claude-in-this-page",
      transcript: transcript(),
      lead: c?.lead,
      options: LISTS,
      inventory,
    });
    if (!result.ok) {
      state.aiStatus = `The reading could not be used (${result.reason}: ${result.detail}). The answers were left as they were.`;
      state.aiBad = true;
    } else {
      state.answer = result.extraction;
      state.aiBudget = result.extraction.budgetEgp;
      state.budgetText = "";
      state.source = "claude";
      const notes = result.notes.length > 0 ? ` Checks applied: ${result.notes.join("; ")}.` : "";
      if (c) {
        const diff = differences(result.extraction, c);
        state.aiStatus =
          (diff.length === 0
            ? "Claude's reading matches the expected one."
            : `Claude's reading differs from the expected one in: ${diff.join("; ")}.`) + notes;
        state.aiBad = diff.length > 0;
      } else {
        state.aiStatus = `Read by Claude.${notes}`;
      }
    }
  } catch (error) {
    const code = error?.code;
    state.aiStatus =
      code === "not_granted"
        ? "Claude was not allowed to answer on this page. Set the answers by hand instead."
        : code === "rate_limited"
          ? "Claude is busy right now. Wait a minute and try again."
          : "Claude could not read the conversation just now. Try again.";
    state.aiBad = true;
    if (code === "not_granted") sample = null;
  } finally {
    busy = false;
    $("read").disabled = !sample;
    $("send").disabled = false;
    draw();
  }
}

// --- Wiring ---

function wire() {
  $("case").addEventListener("change", (event) => {
    loadCase(event.target.value);
    draw();
  });
  for (const field of DROPDOWNS) {
    $(field).addEventListener("change", (event) => {
      state.answer[field] = event.target.value || null;
      edited();
    });
  }
  $("area").addEventListener("change", (event) => {
    const value = event.target.value;
    state.answer.area = value === "" || value === OTHER_AREA ? null : value;
    state.answer.otherArea = value === OTHER_AREA ? (state.answer.otherArea ?? "another area") : null;
    edited();
  });
  $("budget").addEventListener("input", (event) => {
    state.budgetText = event.target.value;
    state.aiBudget = null;
    edited();
  });
  for (const flag of ["wantsHuman", "optedOut"]) {
    $(flag).addEventListener("change", (event) => {
      state.answer[flag] = event.target.checked;
      edited();
    });
  }
  $("isJunk").addEventListener("change", (event) => {
    state.answer.isJunk = event.target.checked;
    state.answer.junkReason = event.target.checked ? $("junkReason").value : null;
    edited();
  });
  $("junkReason").addEventListener("change", (event) => {
    state.answer.junkReason = event.target.value;
    edited();
  });
  $("wentSilent").addEventListener("change", (event) => {
    state.wentSilent = event.target.checked;
    edited();
  });
  $("badPhone").addEventListener("change", (event) => {
    state.phoneValid = !event.target.checked;
    edited();
  });
  $("reset").addEventListener("click", () => {
    if (state.caseId === OWN) state.own = [];
    loadCase(state.caseId);
    draw();
  });
  $("read").addEventListener("click", readWithClaude);
  $("compose").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = $("message").value.trim();
    if (text === "" || busy) return;
    state.own.push(text);
    $("message").value = "";
    draw();
    if (sample) readWithClaude();
    else {
      state.aiStatus = "Claude is not available in this view, so set the answers by hand on the right.";
      draw();
    }
  });
}

function start(saved) {
  buildControls();
  wire();
  if (saved && typeof saved === "object" && typeof saved.caseId === "string" && saved.answer) {
    state = { ...state, ...saved, answer: { ...emptyExtraction(), ...saved.answer } };
    if (state.caseId !== OWN && !currentCase()) loadCase(CASES[0].id);
  } else {
    loadCase(CASES[0].id);
  }
  draw();

  window.claude?.hot?.snapshot(() => state);
  // Claude's answers arrive later than the page, or not at all: the page works either way.
  const asked = window.claude?.use ? window.claude.use("sample") : Promise.resolve(null);
  asked.then((resolved) => {
    sample = resolved;
    $("read").disabled = !sample || busy;
    if (!sample) {
      $("ai-note").textContent =
        "Claude is not available in this view, so a chat cannot be read here. Changing the answers by hand still shows the real scoring.";
    }
  });
}

if (window.claude?.hot?.ready) window.claude.hot.ready(start);
else start(window.claude?.hot?.data ?? {});
