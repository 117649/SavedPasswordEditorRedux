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

const Cc = Components.classes,
      Ci = Components.interfaces,
      Cu = Components.utils;
var { XPCOMUtils } = ChromeUtils.importESModule("resource://gre/modules/XPCOMUtils.sys.mjs");
var { LoginEditor, LoginOperations } = ChromeUtils.importESModule("chrome://savedpasswordeditor/content/LoginEditing.mjs");

const lazy = {};
ChromeUtils.defineLazyGetter(
  lazy, "prefs", () =>
    Cc["@mozilla.org/preferences-service;1"].
      getService(Ci.nsIPrefService).
      getBranch("extensions.savedpasswordeditor."));
XPCOMUtils.defineLazyServiceGetter(
  lazy, "pwdSvc",
  "@mozilla.org/login-manager;1", Ci.nsILoginManager);
XPCOMUtils.defineLazyServiceGetter(
  lazy, "stringSvc",
  "@mozilla.org/intl/stringbundle;1", Ci.nsIStringBundleService);
XPCOMUtils.defineLazyServiceGetter(
  lazy, "alertsSvc",
  "@mozilla.org/alerts-service;1", Ci.nsIAlertsService);
ChromeUtils.defineLazyGetter(
  lazy, "genStrBundle", () =>
    lazy.stringSvc.createBundle(
      "chrome://savedpasswordeditor/locale/spe.properties"));
ChromeUtils.defineLazyGetter(
  lazy, "pmoStrBundle", () =>
    lazy.stringSvc.createBundle(
      "chrome://savedpasswordeditor/locale/pwdmgrOverlay.properties"));

const el = (aWindow, aId) => aWindow.document.getElementById(aId);

function showAlert (aMsg) {
  try {
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init("", "chrome://savedpasswordeditor/skin/key32.png",
      lazy.genStrBundle.GetStringFromName("savedpasswordeditor"), aMsg);
    lazy.alertsSvc.showAlert(alert, null);
  } catch (error) {
    console.error(error);
  }
}

export var SavedPasswordEditor = {
  openSavedPasswords: function () {
    var spWin = Cc["@mozilla.org/appshell/window-mediator;1"].
                  getService(Ci.nsIWindowMediator).
                  getMostRecentWindow("Toolkit:PasswordManager");
    if (spWin)
      spWin.focus();
    else
      Cc["@mozilla.org/embedcomp/window-watcher;1"].
        getService(Ci.nsIWindowWatcher).
        openWindow(
          null, "chrome://savedpasswordeditor/content/passwordmgr/passwordManager.xhtml", "",
          "chrome,titlebar,toolbar,centerscreen,resizable", null);
  },

  updateLoginInfo (aLoginInfo) {
    this.curInfo = aLoginInfo;
  },

  saveLoginInfo: function (aWindow, aEvt) {
    async function _finish (aNewSignon) {
      if (!aNewSignon) return;
      try {
        await LoginOperations.add(aNewSignon);
        showAlert(lazy.genStrBundle.GetStringFromName("logininfosaved"));
      } catch (e) {
        Services.prompt.alert(
          aWindow,
          lazy.genStrBundle.GetStringFromName("error"),
          lazy.pmoStrBundle.formatStringFromName("badnewentry", [e.message], 1));
      }
    }

    LoginEditor.open(aWindow, { action: "new", logins: [this.curInfo], onAccept: _finish });
    this.curInfo = null;
  },

  _finishEdit: async function (aOldSignon, aNewSignon, aParentWindow) {
    if (!aNewSignon) return;

    try {
      await LoginOperations.modify(aOldSignon, aNewSignon);
      showAlert(lazy.genStrBundle.GetStringFromName("logininfochanged"));
    } catch (e) {
      Services.prompt.alert(
        aParentWindow,
        lazy.genStrBundle.GetStringFromName("error"),
        lazy.genStrBundle.formatStringFromName("failed", [e.message], 1));
    }
  },

  _showDisambig(aWindow, aSignons, position, choose) {
    var dp = el(aWindow, "savedpasswordeditor-disambig-popup");
    const request = dp._speChoice;
    while (dp.hasChildNodes()) dp.removeChild(dp.firstChild);
    for (const signon of aSignons) {
      let mi = aWindow.document.createXULElement("menuitem");
      mi.setAttribute("label", signon.username);
      mi.addEventListener("command", () => {
        request.abort();
        choose(signon);
      }, { signal: request.signal });
      dp.appendChild(mi);
    }
    dp.addEventListener("popuphidden", () => request.abort(), { once: true, signal: request.signal });

    var { x, y } = position || el(aWindow, "contentAreaContextMenu").getOuterScreenRect();
    aWindow.setTimeout(() => { if (!request.signal.aborted) dp.openPopupAtScreen(x, y, true); }, 1);
  },

  _editLogin(aWindow, signon) {
    LoginEditor.open(aWindow, { action: "edit", logins: [signon], onAccept: this._finishEdit.bind(null, signon) });
  },

  editLoginInfo(aWindow) {
    return this._chooseLogin(aWindow, false);
  },

  deleteLoginInfo(aWindow) {
    return this._chooseLogin(aWindow, true);
  },

  async _chooseLogin(aWindow, deleting) {
    const loginInfo = this.curInfo;
    this.curInfo = null;
    const dp = el(aWindow, "savedpasswordeditor-disambig-popup");
    dp._speChoice?.abort();
    const request = dp._speChoice = new aWindow.AbortController();
    let signons;
    try {
      signons = await LoginOperations.findForForm(loginInfo);
    } catch (error) {
      if (request.signal.aborted || error?.result === Components.results.NS_ERROR_ABORT) return;
      Services.prompt.alert(aWindow, lazy.genStrBundle.GetStringFromName("error"),
        lazy.genStrBundle.formatStringFromName("failed", [error?.name || "Error"], 1));
      return;
    }
    if (request.signal.aborted) return;
    if (!signons.length) {
      Services.prompt.alert(aWindow, lazy.genStrBundle.GetStringFromName("error"),
        lazy.genStrBundle.GetStringFromName(deleting ? "nologinstodelete" : "nologinstoedit"));
      return;
    }
    const choose = (deleting ? this._deleteLogin : this._editLogin).bind(this, aWindow);
    if (signons.length > 1) this._showDisambig(aWindow, signons, loginInfo.popupPosition, choose);
    else if (deleting) await choose(signons[0]);
    else choose(signons[0]);
  },

  async _deleteLogin(aWindow, signon) {
    try {
      if (lazy.prefs.getBoolPref("confirm_ctxmenu_delete")) {
        let cs = { value: false };
        if (Services.prompt.confirmEx(
          aWindow, lazy.genStrBundle.GetStringFromName("deletinglogininfo"),
          lazy.genStrBundle.GetStringFromName("deletingareyousure"),
          Services.prompt.STD_YES_NO_BUTTONS | Services.prompt.BUTTON_POS_1_DEFAULT
          | Services.prompt.BUTTON_DELAY_ENABLE, null, null, null,
          lazy.genStrBundle.GetStringFromName("deletingdontask"), cs) != 0) return;
        if (cs.value) lazy.prefs.setBoolPref("confirm_ctxmenu_delete", false);
      }
      await LoginOperations.remove(signon);
      showAlert(lazy.genStrBundle.GetStringFromName("logininfodeleted"));
    } catch (e) {
      Services.prompt.alert(
        aWindow,
        lazy.genStrBundle.GetStringFromName("error"),
        lazy.genStrBundle.formatStringFromName("failed", [e.message], 1));
    }
  },
};
