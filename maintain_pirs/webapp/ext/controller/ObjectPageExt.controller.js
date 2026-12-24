/*
 * Object page extension, used by both object pages of the app:
 *   PlannedIndepRqmtItem  - period detail page (row click in the List Report): General Information,
 *                           header button "Edit" opens the edit grid for the PIR of this period (old app: onPressEditBut)
 *   PlannedIndepRqmt      - PIR page (PlannedIndepRqmtItem(...)/to_PlndIndepRqmt(...)) = edit grid
 *                           "Maintain Quantities per Period": footer Save / Cancel / Error
 *                           (old app: SaveDataBtn / CancelDataBtn / ErrorMessageButton)
 * The grid logic is in ext/controller/materialDetail.controller.js.
 */
sap.ui.define([
	"sap/ui/core/Fragment",
	"sap/m/MessageBox",
	"zns/zfftp/maintainpirs/ext/util/AppContext"
], function (Fragment, MessageBox, AppContext) {
	"use strict";

	var GRID_ROUTE = "PlannedIndepRqmtItem/to_PlndIndepRqmt";
	var HEADER_FIELDS = ["Product", "Plant", "MRPArea", "PlndIndepRqmtType", "PlndIndepRqmtVersion", "RequirementPlan", "RequirementSegment"];

	return {

		onInit: function () {
			// the PIR page (entity set PlannedIndepRqmt) hosts the grid; the period page (PlannedIndepRqmtItem) is the detail page
			this._bGridPage = !/PlannedIndepRqmtItem$/.test(this.getView().getId());
			if (this._bGridPage) {
				AppContext.objectPageController = this;
			}
			this.getView().setModel(sap.ui.getCore().getMessageManager().getMessageModel(), "message");
			this.extensionAPI.attachPageDataLoaded(this.onDefinitionOPLoad.bind(this));
		},

		_getBundle: function () {
			return this.getOwnerComponent().getModel("@i18n").getResourceBundle();
		},

		/* page loaded: only the custom buttons, no standard Edit / Delete (old: onDefinitionOPLoad) */
		onDefinitionOPLoad: function () {
			["edit", "delete", "relatedApps"].forEach(function (sId) {
				var oButton = this.byId(sId);
				if (oButton) {
					oButton.setVisible(false);
				}
			}.bind(this));
			if (!this._bGridPage) {
				var oEdit = this.byId("action::EditBtn");
				if (oEdit) {
					oEdit.setType("Emphasized");
				}
				return;
			}
			var oPage = this.byId("objectPage");
			if (oPage && oPage.setShowFooter) {
				oPage.setShowFooter(true);
			}
			var oSave = this.byId("SaveDataBtn");
			if (oSave) {
				oSave.setType("Emphasized");
			}
			this.updateErrorButton();
		},

		/* ---------------- PIR detail page ---------------- */

		/* "Edit" on the period detail page: opens the edit grid for the PIR of this period, in its period type */
		onPressEditBut: function () {
			var oCtx = this.extensionAPI.getBindingContext ? this.extensionAPI.getBindingContext() : this.getView().getBindingContext();
			if (!oCtx) {
				return;
			}
			var oItem = oCtx.getObject();
			var oModel = this.getView().getModel();
			var oRouter = sap.ui.core.UIComponent.getRouterFor(this);
			var that = this;
			var oHeaderKey = {};
			HEADER_FIELDS.forEach(function (f) {
				oHeaderKey[f] = oItem[f];
			});
			var fnKeys = function (sSet, o) {
				return oModel.createKey(sSet, o).replace(new RegExp("^" + sSet + "\\("), "").replace(/\)$/, "");
			};
			sap.ui.core.BusyIndicator.show(0);
			// the PIR header (Version Active) of this period
			oModel.read(oModel.createKey("/PlannedIndepRqmt", oHeaderKey), {
				success: function (oHeader) {
					sap.ui.core.BusyIndicator.hide();
					AppContext.reset();
					AppContext.mode = "EDIT";
					AppContext.PIRData = {
						aContexts: [oHeader],
						periodType: oItem.PeriodType || "M"
					};
					oRouter.navTo(GRID_ROUTE, {
						keys1: fnKeys("PlannedIndepRqmtItem", oItem),
						keys2: fnKeys("PlannedIndepRqmt", oHeaderKey)
					});
				},
				error: function (oError) {
					sap.ui.core.BusyIndicator.hide();
					MessageBox.error((oError && (oError.message + " - " + oError.statusText)) || that._getBundle().getText("NoPIRToOpenEditPage"));
				}
			});
		},

		/* ---------------- edit grid page ---------------- */

		updateErrorButton: function () {
			var oButton = this.byId("ErrorMessageButton");
			if (!oButton) {
				return;
			}
			var iCount = sap.ui.getCore().getMessageManager().getMessageModel().getData().length;
			oButton.setVisible(iCount > 0);
			oButton.setType("Reject");
			oButton.setIcon("sap-icon://message-error");
			oButton.setText(String(iCount));
			oButton.setTooltip(this._getBundle().getText("FooterErrorMessageButtonToolTip"));
		},

		onPressSaveData: function () {
			if (AppContext.gridController) {
				AppContext.gridController.onPressSave();
			}
		},

		onPressCancelData: function (oEvent) {
			if (AppContext.gridController) {
				AppContext.gridController.onCancel(oEvent.getSource());
			}
		},

		onMessagePopoverPress: function (oEvent) {
			var oSource = oEvent.getSource();
			if (!this._pMessagePopover) {
				this._pMessagePopover = Fragment.load({
					id: this.getView().getId(),
					name: "zns.zfftp.maintainpirs.ext.fragment.MessagePopover",
					controller: this
				}).then(function (oPopover) {
					this.getView().addDependent(oPopover);
					return oPopover;
				}.bind(this));
			}
			this._pMessagePopover.then(function (oPopover) {
				oPopover.openBy(oSource);
			});
		}
	};
});
