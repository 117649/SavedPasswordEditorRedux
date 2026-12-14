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

function loginFields(form, aWindow) {
  let usernameField = null;
  let fallback = null;
  let passwordField = null;
  for (const field of form.elements) {
    if (!(field instanceof aWindow.HTMLInputElement)) continue;
    if (field.type == "password") {
      if (passwordField) break;
      passwordField = field;
      if (usernameField) break;
      continue;
    }
    const autocomplete = field.getAttribute("autocomplete")?.toLowerCase().split(/\s+/) || [];
    if (autocomplete.includes("username")) {
      usernameField = field;
    } else if (!passwordField && ["text", "email", "url", "tel", "number"].includes(field.type) &&
               !autocomplete.includes("one-time-code")) {
      fallback = field;
    }
  }
  usernameField ??= fallback;
  return usernameField && passwordField ? { usernameField, passwordField } : null;
}

export function extractLoginForm(form, aWindow = form.ownerDocument.defaultView) {
  const fields = loginFields(form, aWindow);
  if (!fields) return null;

  const hostname = `${aWindow.location.protocol}//${aWindow.location.host}`;
  const action = typeof form.action == "string" && form.action || hostname;
  const formSubmitURL = action.startsWith("javascript:") ? "javascript:" :
    /^([0-9-_A-Za-z]+:\/\/[^/]+)/.exec(action)?.[1];
  if (!formSubmitURL) return null;
  return { hostname, formSubmitURL, ...fields };
}

function* unownedLogins(doc, extract = extractLoginForm) {
  const boundary = 'dialog, fieldset, [role="form"], [role="dialog"]';
  const siblings = new Map();
  for (const password of doc.querySelectorAll('input[type="password" i]')) {
    if (password.form) continue;
    const scope = password.closest(boundary) || doc.body;
    for (let panel = password.parentElement; panel; panel = panel.parentElement) {
      // Across wrappers require a username hint, never a nearby arbitrary text box.
      const shared = panel == password.parentElement && panel != doc.body;
      let elements = (panel == password.parentElement && siblings.get(password)) ||
        Array.from(panel.querySelectorAll("input")).filter(field =>
          !field.form && (field.closest(boundary) || doc.body) == scope &&
          (field.type == "password" || (shared && field.parentElement == panel) ||
           field.autocomplete.split(" ").includes("username") ||
           [field.name, field.id].some(key => /(?:^|[-_.])(?:user(?:[-_.]?(?:name|id))?|login|email|account)\d*$/i.test(key))));
      if (elements.some(field => field.type == "password" && field != password)) {
        if (panel != password.parentElement) break;
        let start = 0;
        for (const [i, field] of elements.entries()) {
          if (field.type != "password") continue;
          if (field.parentElement == panel) siblings.set(field, elements.slice(start, i + 1));
          start = i + 1;
        }
        elements = siblings.get(password);
      }
      const login = extract({ elements }, doc.defaultView);
      if (login) {
        if (login.passwordField == password) yield login;
        break;
      }
      if (panel == scope || siblings.has(password)) break;
    }
  }
}

function* documentLogins(doc, extract) {
  for (const form of doc.forms) {
    const login = extract(form, doc.defaultView);
    if (login) yield login;
  }
  yield* unownedLogins(doc, extract);
}

function fieldNames({ usernameField, passwordField }) {
  return {
    usernameField: usernameField.name || usernameField.id,
    passwordField: passwordField.name || passwordField.id,
  };
}

export class SavedPasswordEditorChild extends JSWindowActorChild {
  receiveMessage({ name }) {
    if (name != "FieldNames" || !this.browsingContext.parent) return [];
    return Array.from(documentLogins(this.document, loginFields), login => {
      const fields = fieldNames(login);
      const action = login.passwordField.form?.getAttribute("action");
      if (action && URL.canParse(action, this.document.baseURI)) {
        const url = new URL(action, this.document.baseURI);
        if (url.protocol == "https:" || url.protocol == "http:") fields.formActionOrigin = url.origin;
      }
      return fields;
    });
  }
}

function formData(login) {
  return {
    hostname: login.hostname, formSubmitURL: login.formSubmitURL,
    username: login.usernameField.value,
    password: login.passwordField.value,
    ...fieldNames(login),
  };
}

export var SavedPasswordEditor = {
  getFormData(element) {
    const doc = element.ownerDocument;
    if (!(element instanceof doc.defaultView.HTMLInputElement)) return null;
    if (element.form) {
      const login = extractLoginForm(element.form);
      return login && formData(login);
    }
    for (const login of unownedLogins(doc)) {
      if (element == login.usernameField || element == login.passwordField) return formData(login);
    }
    return null;
  },

  scanForLoginForms({ target: aMM, data: id }) {
    const logins = [];
    function scan(doc) {
      for (const login of documentLogins(doc, extractLoginForm)) logins.push(formData(login));
      for (const frame of doc.querySelectorAll("iframe, frame")) {
        const child = frame.contentDocument;
        if (child && doc.nodePrincipal.equals(child.nodePrincipal)) scan(child);
      }
    }
    scan(aMM.content.document);
    aMM.sendAsyncMessage("SavedPasswordEditor:loginformsresults" + (id || ""), logins);
  },
};
