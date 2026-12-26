/*
    Saved Password Editor, extension for Gecko applications
    Copyright (C) 2016  Daniel Dawson <danielcdawson@gmail.com>

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

"use strict";

const { LoginOperations } = ChromeUtils.importESModule("chrome://savedpasswordeditor/content/LoginEditing.mjs");
const $ = aEl => document.getElementById(aEl);

const Cc = Components.classes,
      Ci = Components.interfaces,
      prefs = Cc["@mozilla.org/preferences-service;1"].
              getService(Ci.nsIPrefService).
              getBranch("extensions.savedpasswordeditor."),
      THUNDERBIRD = "{3550f703-e582-4d05-9a08-453d09bdfdc6}",
      CONKEROR = "{a79fe89b-6662-4ff4-8e88-09950ad4dfde}";

var pwdCurHidden, genStrBundle, peStrBundle, haveOldSignon,
    oldSignons, editorMode, loginForms, curLoginIdx, guessId, stopGuess;

window.addEventListener(
  "DOMContentLoaded",
  function dclHandler (ev) {
    var pwdField = $("password_text");
    pwdCurHidden = (pwdField.type == "password");
    pwdField.setAttribute("type", "password");
    window.removeEventListener("DOMContentLoaded", dclHandler, false);

    document.documentElement.addEventListener("dialogaccept", event => { if (!setNewSignon()) event.preventDefault(); });
    $("type_group").addEventListener("command", handle_typeSelect, false);
    $("showPassword_btn").addEventListener("command", togglePasswordView, false);
    $("hidePassword_btn").addEventListener("command", togglePasswordView, false);
    $("guessFromPage_btn").addEventListener("command", guessParameters, false);
    $("prevForm_btn").addEventListener("command", prevForm, false);
    $("nextForm_btn").addEventListener("command", nextForm, false);
  },
  false);

window.addEventListener(
  "load",
  function loadHandler (ev) {
    genStrBundle = $("general-string-bundle");
    peStrBundle = $("pwdedit-string-bundle");

    oldSignons = window.arguments[0];
    editorMode = window.arguments[1];

    haveOldSignon = oldSignons.length > 0;
    if (!haveOldSignon)
      oldSignons[0] = { hostname: "", formSubmitURL: "", httpRealm: "",
                        username: "", password: "", usernameField: "",
                        passwordField: "" };

    if (editorMode == 0) $("header").textContent = peStrBundle.getString("newlogin");
    else if (editorMode == 2) $("header").textContent = peStrBundle.getString("clonelogin");
    else $("header").textContent = peStrBundle.getString(oldSignons.length > 1 ? "editmultlogin" : "editlogin");

    var compositeSignon = intersectSignonProps(oldSignons);

    var props = [ "hostname", "formSubmitURL", "httpRealm",
                  "username", "password", "usernameField", "passwordField" ];
    for (let propName of props) {
      let tbox = $(propName + "_text");
      if (compositeSignon[propName] !== undefined) {
        tbox.indefinite = false;
        tbox.autoreindef = false;
        tbox.value = compositeSignon[propName];
      } else {
        tbox.indefinite = true;
        tbox.autoreindef = true;
      }
    }

    if (oldSignons.length > 1) {
      $("type_group").style.display = "none";
      $("type_caption").style.display = "none";

      let haveWebLogin = false, haveAnnotatedLogin = false;
      for (let i = 0; i < oldSignons.length; i++) {
        if (oldSignons[i].httpRealm)
          haveAnnotatedLogin = true;
        else
          haveWebLogin = true;
      }

      if (haveAnnotatedLogin)
        $("formSubmitURL_lbl").disabled = $("formSubmitURL_text").disabled =
          $("guessFromPage_btn").disabled = true;
      if (haveWebLogin)
        $("httpRealm_lbl").disabled = $("httpRealm_text").disabled =
          true;

    } else {
      let type;
      if (!oldSignons[0].httpRealm)
        type = 0;
      else
        type = 1;
      $("type_group").selectedIndex = type;

      handle_typeSelect();

      if (editorMode == 1)
        $("type_group").disabled = true;
    }

    window.setTimeout(afterLoadHandler, 1);
    window.removeEventListener("load", loadHandler, false);
  },
  false);

async function afterLoadHandler () {
  var pwdShownInSPWin = window.arguments[2];
  var alwaysShowPwds = prefs.getBoolPref("always_show_passwords");
  var showpwd = prefs.getIntPref("showpassword");
  if (!LoginOperations.canRevealPasswords()) return setPasswordVisible(false);
  if (alwaysShowPwds || showpwd == 1 || (showpwd == 2 && !pwdCurHidden))
    pwdCurHidden = !pwdShownInSPWin && haveOldSignon && !(await login());
  else
    pwdCurHidden = showpwd != 3 || !pwdShownInSPWin;
  setPasswordVisible(!pwdCurHidden && LoginOperations.canRevealPasswords());
}

function intersectSignonProps (aSignons) {
  const intersection = {};
  const propList = [ "hostname", "formSubmitURL", "httpRealm", "username",
                     "password", "usernameField", "passwordField" ];
  for (let signon of aSignons) {
    for (let prop of propList) {
      if (!intersection.hasOwnProperty(prop))
        intersection[prop] = signon[prop] !== undefined ? signon[prop] : null;
      else if (signon[prop] != intersection[prop])
        intersection[prop] = undefined;
    }
  }

  return intersection;
}

async function login () {
  var modern = "@mozilla.org/security/internalkeytoken;1" in Cc;
  var token;
  if (modern)
    token = Cc["@mozilla.org/security/internalkeytoken;1"].createInstance(Ci.nsIPKCS11Token);
  else
    token = Cc["@mozilla.org/security/pk11tokendb;1"].createInstance(Ci.nsIPK11TokenDB).getInternalKeyToken();
  if (token.hasPassword) {
    try {
      if (modern) { await token.logout(); await token.login(); }
      else token.login(true);
    } catch (e) { return false; }
    return modern ? token.isLoggedIn : token.isLoggedIn();
  }
  return true;
}

function handle_typeSelect () {
  var idx = $("type_group").selectedIndex;
  if (idx == 0) {
    $("formSubmitURL_lbl").disabled = $("formSubmitURL_text").disabled =
      $("usernameField_lbl").disabled = $("usernameField_text").disabled =
      $("passwordField_lbl").disabled = $("passwordField_text").disabled =
      $("guessFromPage_btn").disabled = false;
    $("httpRealm_lbl").disabled = $("httpRealm_text").disabled = true;
  } else {
    $("formSubmitURL_lbl").disabled = $("formSubmitURL_text").disabled =
      $("usernameField_lbl").disabled = $("usernameField_text").disabled =
      $("passwordField_lbl").disabled = $("passwordField_text").disabled =
      $("guessFromPage_btn").disabled = true;
    $("httpRealm_lbl").disabled = $("httpRealm_text").disabled = false;
  }
}

function setPasswordVisible(visible) {
  if (visible) $("password_text").removeAttribute("type");
  else $("password_text").setAttribute("type", "password");
  $("showPassword_btn").hidden = visible || !LoginOperations.canRevealPasswords();
  $("hidePassword_btn").hidden = !visible;
}

async function togglePasswordView () {
  const field = $("password_text");
  const show = field.type == "password";
  if (show && (!LoginOperations.canRevealPasswords() || ((haveOldSignon || field.value) && !(await login())) ||
               !LoginOperations.canRevealPasswords())) return setPasswordVisible(false);
  setPasswordVisible(show);
  window.setTimeout(() => $(show ? "hidePassword_btn" : "showPassword_btn").focus(), 1);
}

function guessParameters () {
  stopGuess?.();
  if (loginForms) loginForms.length = 0;
  curLoginIdx = 0;
  $("prevForm_btn").hidden = $("nextForm_btn").hidden = true;
  const tabs = Services.wm.getMostRecentWindow("navigator:browser").gBrowser;
  const browser = tabs.selectedBrowser;
  const browserMM = browser.messageManager;
  const page = browser.browsingContext.currentWindowGlobal;
  const id = guessId = Services.uuid.generateUUID().toString();
  const reply = "SavedPasswordEditor:loginformsresults" + id;
  const inputs = ["hostname", "username", "password", "formSubmitURL", "usernameField", "passwordField"].map(key => $(key + "_text"));
  const initial = inputs.map(field => field.value);
  const [origin, username, password, submit] = initial;
  const keepOrigin = haveOldSignon || username || password;
  const pageChanged = () => id != guessId || window.closed || tabs.selectedBrowser != browser || !page?.isCurrentGlobal ||
    $("guessFromPage_btn").disabled || inputs.some((field, i) => field.value != initial[i]);

  // Ask frame script to find login form(s)
  var resultHandler = {
    async receiveMessage ({ data: aLoginForms }) {
      if (id != guessId) return;
      stopGuess();
      if (pageChanged()) return;
      // Keep saved and manually entered credentials in the editor, not in the form cache.
      if (keepOrigin) {
        aLoginForms = aLoginForms.filter(form => form.hostname == origin);
        for (const form of aLoginForms) form.username = form.password = undefined;
      }
      // Local recursion stops at the first cross-origin or out-of-process ancestor.
      function scannedLocally(bc) {
        const frame = bc?.currentWindowGlobal;
        return frame == page || (frame && frame.osPid == page.osPid &&
          frame.documentPrincipal?.equals(page.documentPrincipal) && scannedLocally(bc.parent));
      }
      const frames = browser.browsingContext.getAllBrowsingContextsInSubtree().filter(bc => !scannedLocally(bc))
        .map(bc => bc.currentWindowGlobal).filter(frame => frame?.documentPrincipal?.isContentPrincipal &&
          ["https", "http"].includes(frame.documentURI?.scheme) && (!keepOrigin || frame.documentPrincipal.originNoSuffix == origin));
      const results = await Promise.allSettled(frames.map(async frame => frame.getActor("SavedPasswordEditor").sendQuery("FieldNames")));
      if (pageChanged()) return;

      for (const [i, { value }] of results.entries()) {
        if (!frames[i].isCurrentGlobal || !Array.isArray(value)) continue;
        const hostname = frames[i].documentPrincipal.originNoSuffix;
        for (const fields of value) {
          if (typeof fields?.usernameField != "string" || typeof fields.passwordField != "string" ||
              !(fields.usernameField || fields.passwordField)) continue;
          const action = fields.formActionOrigin;
          if (action !== undefined && (typeof action != "string" || !/^https?:\/\//.test(action) ||
              !URL.canParse(action) || new URL(action).origin != action)) continue;
          const form = {
            hostname, formSubmitURL: (hostname == origin && submit) || action || hostname,
            usernameField: fields.usernameField, passwordField: fields.passwordField,
          };
          if (!keepOrigin) form.username = form.password = "";
          aLoginForms.push(form);
        }
      }

      loginForms = aLoginForms;
      curLoginIdx = 0;
      $("prevForm_btn").hidden = $("nextForm_btn").hidden = loginForms.length < 2;
      if (!loginForms.length) {
        Services.prompt.
          alert(window, genStrBundle.getString("error"),
                peStrBundle.getString("nologinform"));
        return;
      }

      _fillFromForm(0);
    },
  };

  stopGuess = () => {
    browserMM.removeMessageListener(reply, resultHandler);
    window.removeEventListener("unload", stopGuess);
    stopGuess = null;
  };
  window.addEventListener("unload", stopGuess);
  browserMM.addMessageListener(reply, resultHandler);
  try {
    browserMM.sendAsyncMessage("SavedPasswordEditor:scanforloginforms", id);
  } catch (error) {
    stopGuess();
    throw error;
  }
}

function _fillFromForm (aIdx) {
  curLoginIdx = aIdx;
  var loginForm = loginForms[aIdx];
  $("hostname_text").value = loginForm.hostname;
  $("formSubmitURL_text").value = loginForm.formSubmitURL;
  $("usernameField_text").value = loginForm.usernameField;
  $("passwordField_text").value = loginForm.passwordField;
  if (!LoginOperations.canRevealPasswords() || loginForm.password) setPasswordVisible(false);
  if (loginForm.password !== undefined) {
    $("username_text").value = loginForm.username;
    $("password_text").value = loginForm.password;
  }

  for (let prfx of ["hostname", "formSubmitURL", "username", "password",
                         "usernameField", "passwordField"]) {
    let chgEvt = document.createEvent("Event");
    chgEvt.initEvent("change", true, true);
    $(prfx + "_text").dispatchEvent(chgEvt);
  }

  if (curLoginIdx == 0)
    $("prevForm_btn").disabled = true;
  else
    $("prevForm_btn").disabled = false;

  if (curLoginIdx == loginForms.length - 1)
    $("nextForm_btn").disabled = true;
  else
    $("nextForm_btn").disabled = false;
}

function prevForm () {
  if (curLoginIdx > 0) _fillFromForm(curLoginIdx - 1);
}

function nextForm () {
  if (curLoginIdx < loginForms.length - 1) _fillFromForm(curLoginIdx + 1);
}

function setNewSignon () {
  var hostname = $("hostname_text"),
      formSubmitURL = $("formSubmitURL_text"),
      httpRealm = $("httpRealm_text"),
      username = $("username_text"),
      password = $("password_text"),
      usernameField = $("usernameField_text"),
      passwordField = $("passwordField_text");
  var newProps = {
    hostname: hostname.qvalue,
    username: username.qvalue,
    password: password.qvalue,
  };

  if (oldSignons.length > 1)
    var type = -1;
  else
    var type = $("type_group").selectedIndex;

  if (type == -1) {
    newProps.formSubmitURL =
      formSubmitURL.indefinite ? undefined : formSubmitURL.disabled ? null :
      formSubmitURL.qvalue;
    newProps.httpRealm =
      httpRealm.indefinite ? undefined : httpRealm.disabled ? null :
      httpRealm.qvalue;
    newProps.usernameField =
      usernameField.indefinite ? undefined : usernameField.qvalue;
    newProps.passwordField =
      passwordField.indefinite ? undefined : passwordField.qvalue;
  } else if (type == 0) {
    newProps.formSubmitURL = formSubmitURL.qvalue;
    newProps.httpRealm = null;
    newProps.usernameField = usernameField.qvalue;
    newProps.passwordField = passwordField.qvalue;
  } else {
    newProps.formSubmitURL = null;
    newProps.httpRealm = httpRealm.qvalue;
    newProps.usernameField = newProps.passwordField = "";
  }

  if (!newProps.hostname && newProps.hostname !== undefined) {
    Services.prompt.
      alert(window, genStrBundle.getString("error"),
            peStrBundle.getString("emptyhost"));
    return false;
  }

  if ((type == 0 && !newProps.formSubmitURL
       && newProps.formSubmitURL !== undefined)
      || (type == 1 && !newProps.httpRealm
          && newProps.httpRealm !== undefined)) {
    Services.prompt.
      alert(window, genStrBundle.getString("error"),
            peStrBundle.getString("emptysecondary"));
    return false;
  }

  if (oldSignons.length > 1 && newProps.hostname !== undefined
      && newProps.httpRealm !== undefined
      && newProps.username !== undefined
      && (newProps.formSubmitURL !== undefined
          || newProps.httpRealm !== undefined)) {
    Services.prompt.
      alert(window, genStrBundle.getString("error"),
            peStrBundle.getString("multduplogins"));
    return false;
  }

  if (window.arguments[3].callback) {
    let parentWindow = null;
    if (window.arguments[3].parentWindow)
      parentWindow = window.arguments[3].parentWindow;
    window.arguments[3].callback(newProps, parentWindow);
  } else
    window.arguments[3].newSignon = newProps;

  return true;
}
