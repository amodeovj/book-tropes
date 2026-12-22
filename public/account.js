// ================= The account page =================
const $ = id => document.getElementById(id);
const views = ["signed-out", "recovery", "signed-in"];
let inRecovery = false;

function show(view) {
  $("status").hidden = true;
  for (const name of views) $(name).hidden = name !== view;
}

function say(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle("error", isError);
}

// Switch between the sign-in, sign-up and forgot-password forms.
function showForm(name) {
  $("sign-in-form").hidden = name !== "sign-in";
  $("sign-up-form").hidden = name !== "sign-up";
  $("forgot-form").hidden = name !== "forgot";
  for (const tab of document.querySelectorAll(".auth-tab")) {
    tab.classList.toggle("active", tab.dataset.tab === name);
  }
  say("message", "");
}

for (const tab of document.querySelectorAll(".auth-tab")) {
  tab.addEventListener("click", () => showForm(tab.dataset.tab));
}
$("forgot").addEventListener("click", () => showForm("forgot"));
$("back-to-sign-in").addEventListener("click", () => showForm("sign-in"));

// Disable a form's button while it's working, so it can't be clicked twice.
async function busy(form, work) {
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    await work();
  } finally {
    button.disabled = false;
  }
}

async function start() {
  const sb = await getSupabase();
  if (!sb) {
    $("status").textContent = "Accounts aren't set up on this site yet.";
    return;
  }

  // Where to go after signing in, e.g. account.html?next=admin.html
  const next = new URLSearchParams(location.search).get("next");
  const safeNext = next && /^[a-z]+\.html$/.test(next) ? next : null;

  async function showSignedIn(session) {
    $("email").textContent = session.user.email;
    show("signed-in");
    try {
      const me = await authFetch("/api/me");
      $("admin-link").hidden = !me.isAdmin;
    } catch {
      $("admin-link").hidden = true;
    }
  }

  async function render(session) {
    if (inRecovery) return show("recovery");
    if (!session) return show("signed-out");
    if (safeNext) return location.replace(safeNext);
    await showSignedIn(session);
  }

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") inRecovery = true;
    // Run after Supabase finishes its own work, as its docs advise.
    setTimeout(() => render(session), 0);
  });

  await render((await sb.auth.getSession()).data.session);

  // ---------- Sign in ----------
  $("sign-in-form").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    busy(form, async () => {
      say("message", "Signing in…");
      const { error } = await sb.auth.signInWithPassword({
        email: form.email.value.trim(),
        password: form.password.value
      });
      if (error) say("message", friendlyError(error), true);
    });
  });

  // ---------- Create an account ----------
  $("sign-up-form").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    busy(form, async () => {
      say("message", "Creating your account…");
      const { data, error } = await sb.auth.signUp({
        email: form.email.value.trim(),
        password: form.password.value,
        options: { emailRedirectTo: location.origin + "/account.html" }
      });
      if (error) return say("message", friendlyError(error), true);
      if (!data.session) {
        form.reset();
        say("message", "Almost there! Check your email and click the link to confirm your account.");
      }
    });
  });

  // ---------- Forgot password ----------
  $("forgot-form").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    busy(form, async () => {
      const { error } = await sb.auth.resetPasswordForEmail(form.email.value.trim(), {
        redirectTo: location.origin + "/account.html"
      });
      if (error) return say("message", friendlyError(error), true);
      say("message", "If that email has an account, a reset link is on its way.");
    });
  });

  // ---------- New password (after the reset email) ----------
  $("new-password-form").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    busy(form, async () => {
      const { error } = await sb.auth.updateUser({ password: form.password.value });
      if (error) return say("recovery-message", friendlyError(error), true);
      inRecovery = false;
      say("recovery-message", "");
      await render((await sb.auth.getSession()).data.session);
      say("account-message", "Your new password is saved.");
    });
  });

  // ---------- Sign out ----------
  $("sign-out").addEventListener("click", async () => {
    await sb.auth.signOut();
  });

  // ---------- Delete account ----------
  $("delete-form").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    if (form.confirm.value.trim() !== "DELETE") {
      return say("account-message", "Please type DELETE in capitals to confirm.", true);
    }
    busy(form, async () => {
      try {
        await authFetch("/api/account/delete", { method: "POST" });
        await sb.auth.signOut();
        say("message", "Your account has been deleted. Sorry to see you go!");
      } catch (error) {
        say("account-message", error.message, true);
      }
    });
  });
}

// Turn Supabase's error messages into friendlier ones.
function friendlyError(error) {
  const text = error.message || String(error);
  if (/invalid login credentials/i.test(text)) return "That email and password don't match.";
  if (/email not confirmed/i.test(text)) return "Please confirm your email first. Check your inbox for the link.";
  if (/already registered/i.test(text)) return "There's already an account with that email. Try signing in.";
  if (/rate limit|too many/i.test(text)) return "Too many tries. Please wait a few minutes and try again.";
  return text;
}

start();
