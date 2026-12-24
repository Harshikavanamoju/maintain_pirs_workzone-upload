/*
 * List Report extension - Maintain PIRs (service ZUI_FTPPLND_INDEP_RQMT_O2_SRV, list entity PlannedIndepRqmtItem)
 *
 * Ported from zns.zf_ftp.pir_upload_program (service PP_FCDM_MASS_MAINT). Same functions:
 *   custom filters, Create, Upload and Edit, Edit (n), Error Log.
 * Differences:
 *   - No Area of Responsibility (AOR) logic: no AORHandler, no MRP_AoR_changed event, no AreaOfResponsibilitySet,
 *     no AOR welcome dialog.
 *   - Period Indicator also offers Daily (D).
 *   - The list shows periods (PlannedIndepRqmtItem). Edit / Create work on the PIRs of the selected rows
 *     (several selected periods of one PIR = one PIR).
 *   - Custom filters: Period Indicator (PeriodType eq 'M'|'W'|'D') and Last Change Date (LastChangeDate between).
 */
sap.ui.define([
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/ui/model/json/JSONModel",
	"sap/ui/core/Fragment",
	"sap/ui/core/message/Message",
	"sap/ui/core/library",
	"zns/zfftp/maintainpirs/ext/util/AppContext",
	"zns/zfftp/maintainpirs/ext/util/PeriodUtil"
], function (MessageBox, MessageToast, Filter, FilterOperator, JSONModel, Fragment, Message, coreLibrary, AppContext, PeriodUtil) {
	"use strict";

	var MessageType = coreLibrary.MessageType;
	var ValueState = coreLibrary.ValueState;

	/* Fiori Elements route of the PIR page (PlannedIndepRqmtItem(keys1)/to_PlndIndepRqmt(keys2)) that hosts the
	   "Maintain Quantities per Period" grid */
	var NAV_ROUTE = "PlannedIndepRqmtItem/to_PlndIndepRqmt";
	var HEADER_FIELDS = ["Product", "Plant", "MRPArea", "PlndIndepRqmtType", "PlndIndepRqmtVersion", "RequirementPlan", "RequirementSegment"];
	var CHUNK = 25;

	/*
	 * Create dialog lists (requirement type / version with texts).
	 * Only ZUI_FTPPLND_INDEP_RQMT_O2_SRV is used (no other service). It has no value-help sets for requirement type /
	 * version yet, so the standard values below are shown. When the backend adds such an entity set
	 * (see VH_TYPE_SETS / VH_VERSION_SETS) it is read automatically and its entries are added.
	 * Types / versions of existing PIRs of the material are always added.
	 */
	var REQ_TYPES = [
		["BSF", "Gross planned indep. reqmts"],
		["LSF", "Make-to-stock production"],
		["VSE", "Planning w/o final assembly"],
		["VSEP", "Plng w/o ass. (pMRP, no conf)"],
		["VSF", "Planning with Final Assembly"],
		["VSFB", "Planning for assemblies"]
	];
	/* versions as shown in the old app's Create dialog (texts as maintained in the system) */
	var VERSIONS = [
		["00", "Requirements Plan"],
		["01", "REQUIREMENTS PLAN 1"],
		["02", "SIMULATION 2"],
		["03", "SIMULATION 3"],
		["04", "VERSION 04"],
		["05", "VERSION 05"],
		["AA", "QUOTA FRM SALES PLAN"],
		["AB", "SALES PLAN"],
		["AG", "QUOTA FRM PROD. PLAN"],
		["GP", "PRODUCTION PLAN"],
		["IS", "MAT.FROM INFO STRUC."],
		["P1", "VERSION P1"],
		["PG", "COPY PG MEMBERS"],
		["S2", "VERSION S2"],
		["T1", "VERSION T1"],
		["X9", "VERSION X9"]
	];
	/* fields searched by the Search field of the filter bar (contains, any of them) */
	var SEARCH_FIELDS = ["Product", "Plant", "MRPArea", "PlndIndepRqmtVersion", "PlndIndepRqmtType", "RequirementPlan", "LastChangedByUser"];
	/* entity sets / fields looked for in the service (same names as in the old service) */
	var VH_TYPE_SETS = [{ set: "I_PlndIndepRqmtTypeValHelp", key: "PlndIndepRqmtType", text: "RequirementTypeName" },
		{ set: "PlannedIndepRqmtType", key: "PlndIndepRqmtType", text: "RequirementTypeName" }];
	var VH_VERSION_SETS = [{ set: "PlannedIndepRqmtVersion", key: "Version", text: "PlndIndepRqmtVersionText" },
		{ set: "MRPVersionVHSet", key: "Version", text: "DmndFcstVersionText" }];

	function toListItems(mMap) {
		return Object.keys(mMap).sort().map(function (k) {
			return {
				key: k,
				text: mMap[k] ? k + " (" + mMap[k] + ")" : k
			};
		});
	}

	/* Edm.DateTime (date only) for the LastChangeDate filter: local calendar day as UTC midnight */
	function utcDay(d) {
		return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
	}

	/* CSV layout - identical to the old app; also used by Download Template (columns A-I, periods from J) */
	var UPLOAD_FIXED_COLUMNS = ["MaterialID", "Plant", "MRPArea", "Version", "ReqType", "VersionActive", "ReqPlan", "ReqSeg", "UoM"];
	/* CSV layout of the template = the 5 fixed columns of the object page grid, then the periods */
	var GRID_MATERIAL_HEADER = "Material (Plant / MRP Area / Version / ReqType)";
	var GRID_FIXED_COLUMNS = [GRID_MATERIAL_HEADER, "VersionActive", "ReqPlan", "ReqSeg", "UoM"];
	/* header names accepted in an upload file (compared without case, spaces, _ - . ( ) /) */
	var HEADER_ALIASES = {
		MaterialID: ["materialid", "material", "materialnumber", "product", "materialmrparea", "materialmrpareaversion"],
		Plant: ["plant"],
		MRPArea: ["mrparea", "mrp"],
		Version: ["version", "plndindeprqmtversion", "requirementsversion", "requirementversion"],
		ReqType: ["reqtype", "requirementtype", "requirementstype", "plndindeprqmttype", "type"],
		VersionActive: ["versionactive", "active", "plndindeprqmtisactive"],
		ReqPlan: ["reqplan", "requirementplan", "requirementsplan"],
		ReqSeg: ["reqseg", "requirementsegment", "segment"],
		UoM: ["uom", "unit", "unitofmeasure", "baseunit", "bun"]
	};
	HEADER_ALIASES[GRID_MATERIAL_HEADER] = ["materialplantmrpareaversionreqtype"];

	function normHeader(s) {
		return String(s || "").toLowerCase().replace(/[\s_\-.()\/]/g, "");
	}

	function headerMatches(sFound, sExpected) {
		var n = normHeader(sFound);
		return n === normHeader(sExpected) || (HEADER_ALIASES[sExpected] || []).indexOf(n) > -1;
	}

	function csvEscape(v) {
		v = v === null || v === undefined ? "" : String(v);
		return /[",;\n]/.test(v) ? "\"" + v.replace(/"/g, "\"\"") + "\"" : v;
	}

	function downloadCsv(aLines, sFileName) {
		var oBlob = new Blob(["\uFEFF" + aLines.join("\r\n")], {
			type: "text/csv;charset=utf-8"
		});
		var sUrl = URL.createObjectURL(oBlob);
		var oLink = document.createElement("a");
		oLink.href = sUrl;
		oLink.download = sFileName;
		document.body.appendChild(oLink);
		oLink.click();
		document.body.removeChild(oLink);
		setTimeout(function () {
			URL.revokeObjectURL(sUrl);
		}, 1000);
	}

	/* "FG126 (1010 / 1010 / 00 / LSF)" -> keys, or null */
	function parseMaterialCell(sCell) {
		var m = /^(.+?)\s*\(\s*([^/]+?)\s*\/\s*([^/]+?)\s*\/\s*([^/]+?)\s*\/\s*([^/)]+?)\s*\)\s*$/.exec(String(sCell || "").replace(/\s+/g, " ").trim());
		if (!m) {
			return null;
		}
		return {
			Product: m[1].trim(),
			Plant: m[2],
			MRPArea: m[3],
			PlndIndepRqmtVersion: m[4],
			PlndIndepRqmtType: m[5]
		};
	}

	function pirKey(o) {
		return [o.Product, o.Plant, o.MRPArea, o.PlndIndepRqmtType, o.PlndIndepRqmtVersion, o.RequirementPlan || "", o.RequirementSegment || ""]
			.join("|");
	}

	/* Splits one CSV line; supports "quoted" values and ; or , as separator */
	function splitCsvLine(sLine, sSep) {
		var aOut = [],
			sCur = "",
			bQuoted = false;
		for (var i = 0; i < sLine.length; i++) {
			var c = sLine[i];
			if (c === "\"") {
				if (bQuoted && sLine[i + 1] === "\"") {
					sCur += "\"";
					i++;
				} else {
					bQuoted = !bQuoted;
				}
			} else if (c === sSep && !bQuoted) {
				aOut.push(sCur.trim());
				sCur = "";
			} else {
				sCur += c;
			}
		}
		aOut.push(sCur.trim());
		return aOut;
	}

	return {

		/* ============================== init ============================== */

		onInit: function () {
			var oView = this.getView();
			var oBundle = this._getBundle();

			// no AOR handler / AOR event bus / AOR request error handling any more

			var oSmartTable = this.byId("listReport");
			var oTable = oSmartTable && oSmartTable.getTable();
			if (oTable && oTable.attachRowSelectionChange) {
				oTable.attachRowSelectionChange(this.rowSelectionChange, this);
			}
			// grid table with multi selection: selection is handled by a selection plugin
			var oPlugin = this._getSelectionPlugin();
			if (oPlugin && oPlugin.attachSelectionChange) {
				oPlugin.attachSelectionChange(this.rowSelectionChange, this);
			}
			if (oSmartTable) {
				oSmartTable.attachDataReceived(this.onUpdate, this);
			}

			var oEditButton = this.byId("idEditButton");
			if (oEditButton) {
				oEditButton.setType("Emphasized");
				oEditButton.setTooltip(oBundle.getText("NavigationButtonToolTipEdit"));
			}
			var oUploadButton = this.byId("idUploadButton");
			if (oUploadButton) {
				oUploadButton.setTooltip(oBundle.getText("UploadandEditButtonToolTip"));
			}
			var oTemplateButton = this.byId("idDownloadTemplateButton");
			if (oTemplateButton) {
				oTemplateButton.setTooltip(oBundle.getText("DownloadTemplateButtonToolTip"));
				oTemplateButton.setIcon("sap-icon://slim-arrow-down");
				oTemplateButton.setIconFirst(false);
			}
			var oCreateButton = this.byId("idCreateButton");
			if (oCreateButton) {
				oCreateButton.setTooltip(oBundle.getText("CreateButtonToolTip"));
			}
			var oErrorButton = this.byId("ErrorLogButton");
			if (oErrorButton) {
				oErrorButton.setType("Emphasized");
				oErrorButton.setTooltip(oBundle.getText("UploadErrorMessageButtonToolTip"));
			}

			oView.setModel(sap.ui.getCore().getMessageManager().getMessageModel(), "message");

			var oFilterBar = this.byId("listReportFilter");
			if (oFilterBar) {
				oFilterBar.attachFilterChange(function () {
					// user changed the filters -> leave the "uploaded PIRs" view (old: UploadFlag reset)
					if (!this._bIgnoreFilterChange && this._aUploadedKeys) {
						this._aUploadedKeys = null;
					}
				}, this);
			}

			// returning from the object page (old: HashChanger hashChanged -> updateTableData)
			var oRouter = sap.ui.core.UIComponent.getRouterFor(this);
			if (oRouter) {
				oRouter.attachRouteMatched(function (oEvent) {
					var sRoute = oEvent.getParameter("name");
					if (sRoute === "root" || sRoute === "rootquery") {
						this.updateTableData();
					}
				}, this);
			}
		},

		onBeforeRendering: function () {
			this._setButtonState();
			var oSmartTable = this.byId("listReport");
			if (oSmartTable) {
				this.hideFilterTabInP13nDialogSettings(oSmartTable);
				oSmartTable.setUseExportToExcel(true);
			}
			this._setFooterVisible(false);
		},

		/**
		 * Hides the filter tab in the P13nDialog of a SmartTable
		 * @param {sap.ui.comp.smarttable.SmartTable} oSmartTable SmartTable
		 */
		hideFilterTabInP13nDialogSettings: function (oSmartTable) {
			oSmartTable.data("p13nDialogSettings", {
				filter: {
					visible: false
				}
			});
		},

		_getBundle: function () {
			return this.getOwnerComponent().getModel("@i18n").getResourceBundle();
		},

		_getModel: function () {
			return this.getOwnerComponent().getModel();
		},

		_setFooterVisible: function (bVisible) {
			var oPage = this.byId("page");
			if (oPage && oPage.setShowFooter) {
				oPage.setShowFooter(bVisible);
			}
		},

		/* ============================== custom filters ============================== */

		onInitSmartFilterBarExtension: function (oEvent) {
			var oSmartFilterBar = oEvent.getSource();
			if (oSmartFilterBar instanceof sap.ui.comp.smartfilterbar.SmartFilterBar) {
				this._getCustomVariant(oSmartFilterBar);
				this._setCustomVariant(oSmartFilterBar);
			}
		},

		/* restore custom filter values from a variant */
		_getCustomVariant: function (oSmartFilterBar) {
			var that = this;
			oSmartFilterBar.attachAfterVariantLoad(function () {
				var oCustom = (oSmartFilterBar.getFilterData() || {})._CUSTOM;
				if (!oCustom) {
					return;
				}
				that.byId("PeriodIndicator-comboBox").setSelectedKey(oCustom.period || "M");
				that.byId("basicSearch-field").setValue(oCustom.search || "");
				var oCal = that.byId("LastChangeDate-calendar");
				oCal.setDateValue(oCustom.changedFrom ? new Date(oCustom.changedFrom) : null);
				oCal.setSecondDateValue(oCustom.changedTo ? new Date(oCustom.changedTo) : null);
			});
		},

		/* store custom filter values in a variant */
		_setCustomVariant: function (oSmartFilterBar) {
			var that = this;
			oSmartFilterBar.attachBeforeVariantFetch(function () {
				oSmartFilterBar.setFilterData({
					_CUSTOM: {
						period: that.byId("PeriodIndicator-comboBox").getSelectedKey(),
						search: that.byId("basicSearch-field").getValue(),
						changedFrom: that.byId("LastChangeDate-calendar").getDateValue(),
						changedTo: that.byId("LastChangeDate-calendar").getSecondDateValue()
					}
				});
			});
		},

		onSelect: function (oEvent) {
			oEvent.getSource().fireChange();
		},

		/* Period Indicator: filters the list (PeriodType) and is the period type of Edit / Create */
		onSelectionChange: function () {
			this._getPeriodIndicator();
			this._filterChanged();
		},

		/* Search field: Enter / magnifier -> Go; typing -> table marked as outdated */
		onBasicSearch: function () {
			var oSmartFilterBar = this.byId("listReportFilter");
			if (oSmartFilterBar) {
				oSmartFilterBar.search();
			}
		},

		onBasicSearchLiveChange: function () {
			this._filterChanged();
		},

		/* Last Change Date calendar */
		onLastChangeDateChange: function (oEvent) {
			var oCal = oEvent.getSource();
			var bValid = oEvent.getParameter("valid") !== false;
			oCal.setValueState(bValid ? ValueState.None : ValueState.Error);
			this._filterChanged();
		},

		/* tells the filter bar that a custom filter changed (table shown as outdated until Go) */
		_filterChanged: function () {
			var oSmartFilterBar = this.byId("listReportFilter");
			if (oSmartFilterBar) {
				oSmartFilterBar.fireFilterChange();
			}
		},

		_getPeriodIndicator: function () {
			var oCombo = this.byId("PeriodIndicator-comboBox");
			AppContext.lastPeriodType = (oCombo && oCombo.getSelectedKey()) || "M";
			return AppContext.lastPeriodType;
		},

		onBeforeRebindTableExtension: function (oEvent) {
			var oBindingParams = oEvent.getParameter("bindingParams");
			oBindingParams.parameters = oBindingParams.parameters || {};
			var oSmartTable = oEvent.getSource();
			var oSmartFilterBar = this.byId(oSmartTable.getSmartFilterId());
			if (!(oSmartFilterBar instanceof sap.ui.comp.smartfilterbar.SmartFilterBar)) {
				return;
			}
			// Period Indicator -> PeriodType eq 'M' | 'W' | 'D'
			var sPeriodType = this.byId("PeriodIndicator-comboBox").getSelectedKey();
			if (sPeriodType) {
				oBindingParams.filters.push(new Filter("PeriodType", FilterOperator.EQ, sPeriodType));
			}
			// Search field -> any of SEARCH_FIELDS contains the text (the service has no backend search)
			var oSearch = this.byId("basicSearch-field");
			var sTerm = ((oSearch && oSearch.getValue()) || "").trim().toUpperCase();
			if (sTerm) {
				oBindingParams.filters.push(new Filter({
					filters: SEARCH_FIELDS.map(function (sField) {
						return new Filter(sField, FilterOperator.Contains, sTerm);
					}),
					and: false
				}));
			}
			// Last Change Date (calendar) -> LastChangeDate between from and to
			var oCal = this.byId("LastChangeDate-calendar");
			var dFrom = oCal.getDateValue(),
				dTo = oCal.getSecondDateValue() || dFrom;
			if (dFrom) {
				oBindingParams.filters.push(new Filter("LastChangeDate", FilterOperator.BT, utcDay(dFrom), utcDay(dTo)));
			}

			// after "Upload and Edit" -> back: show only the uploaded PIRs (old: rows removed from the table)
			if (this._aUploadedKeys && this._aUploadedKeys.length) {
				var aKeyFilters = this._aUploadedKeys.map(function (o) {
					return new Filter({
						filters: [
							new Filter("Product", FilterOperator.EQ, o.Product),
							new Filter("Plant", FilterOperator.EQ, o.Plant),
							new Filter("MRPArea", FilterOperator.EQ, o.MRPArea),
							new Filter("PlndIndepRqmtType", FilterOperator.EQ, o.PlndIndepRqmtType),
							new Filter("PlndIndepRqmtVersion", FilterOperator.EQ, o.PlndIndepRqmtVersion),
							new Filter("RequirementPlan", FilterOperator.EQ, o.RequirementPlan || ""),
							new Filter("RequirementSegment", FilterOperator.EQ, o.RequirementSegment || "")
						],
						and: true
					});
				});
				oBindingParams.filters.push(new Filter({
					filters: aKeyFilters,
					and: false
				}));
			}
		},

		/* ============================== table / buttons ============================== */

		/* the PIRs (header keys) of the selected period rows, without duplicates */
		_getSelectedPIRs: function () {
			var mSeen = {};
			return this.extensionAPI.getSelectedContexts().map(function (oCtx) {
				return oCtx.getObject();
			}).filter(function (o) {
				var k = pirKey(o);
				if (!o || mSeen[k]) {
					return false;
				}
				mSeen[k] = true;
				return true;
			});
		},

		_setButtonState: function () {
			var iSelected = this._getSelectedPIRs().length;
			var oBundle = this._getBundle();
			// enabled / disabled by Fiori Elements (requiresSelection); here only the number of PIRs on the Edit button
			var oEdit = this.byId("idEditButton");
			if (oEdit) {
				oEdit.setText(iSelected > 0 ? oBundle.getText("NavigationButtonTextEdit") + " (" + iSelected + ")" : oBundle.getText(
					"NavigationButtonTextEdit"));
			}
		},

		rowSelectionChange: function () {
			this._setButtonState();
		},

		_getSelectionPlugin: function () {
			var oSmartTable = this.byId("listReport");
			var oTable = oSmartTable && oSmartTable.getTable();
			var aPlugins = (oTable && oTable.getPlugins && oTable.getPlugins()) || [];
			return aPlugins.filter(function (p) {
				return p.isA && p.isA("sap.ui.table.plugins.SelectionPlugin");
			})[0] || (oTable && oTable.getDependents ? oTable.getDependents().filter(function (p) {
				return p.isA && p.isA("sap.ui.table.plugins.SelectionPlugin");
			})[0] : null);
		},

		onUpdate: function () {
			var oTable = this.byId("listReport").getTable();
			// after upload: select the uploaded rows (old app did the same)
			if (this._bSelectUploaded) {
				this._bSelectUploaded = false;
				setTimeout(function () {
					var oPlugin = this._getSelectionPlugin();
					var iCount = oTable.getBinding("rows") ? oTable.getBinding("rows").getLength() : 0;
					if (oPlugin && iCount) {
						oPlugin.addSelectionInterval(0, iCount - 1);
					} else if (oTable.selectAll) {
						oTable.selectAll();
					}
					this._setButtonState();
				}.bind(this), 300);
			}
			this._setButtonState();
		},

		/* called when the List Report is shown again (back from the object page) */
		updateTableData: function () {
			// returning from the object page (Cancel button or the shell back button)
			if (!AppContext.back && !AppContext.mode) {
				return;
			}
			AppContext.back = false;
			AppContext.mode = null;
			if (AppContext.uploadedKeys && AppContext.uploadedKeys.length) {
				this.setFilter(AppContext.uploadedKeys);
				AppContext.uploadedKeys = null;
			} else {
				this.extensionAPI.refreshTable();
			}
			var bErrors = sap.ui.getCore().getMessageManager().getMessageModel().getData().length > 0;
			this._setFooterVisible(bErrors);
		},

		/* show the uploaded PIRs in the table (old: setFilter) */
		setFilter: function (aKeys) {
			var oSmartFilterBar = this.byId("listReportFilter");
			var aProducts = Array.from(new Set(aKeys.map(function (o) {
				return o.Product;
			})));
			this._bIgnoreFilterChange = true;
			try {
				var oData = oSmartFilterBar.getFilterData() || {};
				oData.Product = {
					items: aProducts.map(function (p) {
						return {
							key: p,
							text: p
						};
					})
				};
				oSmartFilterBar.setFilterData(oData, true);
				var oPeriodIndicator = this.byId("PeriodIndicator-comboBox");
				if (aKeys[0] && aKeys[0].PeriodType && oPeriodIndicator) {
					oPeriodIndicator.setSelectedKey(aKeys[0].PeriodType);
				}
				var oCal = this.byId("LastChangeDate-calendar");
				if (oCal) {
					oCal.setDateValue(null);
					oCal.setSecondDateValue(null);
				}
			} finally {
				this._bIgnoreFilterChange = false;
			}
			this._aUploadedKeys = aKeys;
			this._bSelectUploaded = true;
			oSmartFilterBar.search();
		},

		/* ============================== Error Log (footer) ============================== */

		handleMessagePopoverPress: function (oEvent) {
			var oSource = oEvent.getSource();
			this._getMessagePopover().then(function (oPopover) {
				oPopover.openBy(oSource);
			});
		},

		_getMessagePopover: function () {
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
			return this._pMessagePopover;
		},

		/* ============================== navigation to the object page ============================== */

		/*
		 * The "Maintain Quantities per Period" grid is on the PIR page (PlannedIndepRqmt, reached through
		 * PlannedIndepRqmtItem(keys1)/to_PlndIndepRqmt(keys2)). Fiori Elements reads the entities of the URL, so
		 * an existing period and its PIR are needed: a period of the given PIR, otherwise any period.
		 */
		_getNavigationItem: function (oHeader) {
			var oModel = this._getModel();
			function read(aFilters) {
				return new Promise(function (resolve, reject) {
					oModel.read("/PlannedIndepRqmtItem", {
						filters: aFilters,
						urlParameters: {
							"$top": 1
						},
						success: function (oData) {
							resolve(oData.results && oData.results[0]);
						},
						error: reject
					});
				});
			}
			var aHeaderFilters = oHeader ? this._headerFilters(oHeader) : [];
			return read(aHeaderFilters).then(function (oItem) {
				return oItem || (oHeader ? read([]) : oItem);
			});
		},

		_headerFilters: function (o) {
			return HEADER_FIELDS.map(function (f) {
				return new Filter(f, FilterOperator.EQ, o[f] || "");
			});
		},

		_keyString: function (sEntitySet, o) {
			var oModel = this._getModel();
			return oModel.createKey(sEntitySet, o).replace(new RegExp("^" + sEntitySet + "\\("), "").replace(/\)$/, "");
		},

		navigateToEditPIR: function (oHeader) {
			var that = this;
			sap.ui.core.BusyIndicator.show(0);
			return this._getNavigationItem(oHeader).then(function (oItem) {
				sap.ui.core.BusyIndicator.hide();
				if (!oItem) {
					MessageBox.error(that._getBundle().getText("NoPIRToOpenEditPage"));
					return;
				}
				var oHeaderKey = {};
				HEADER_FIELDS.forEach(function (f) {
					oHeaderKey[f] = oItem[f];
				});
				AppContext.back = false;
				sap.ui.core.UIComponent.getRouterFor(that).navTo(NAV_ROUTE, {
					keys1: that._keyString("PlannedIndepRqmtItem", oItem),
					keys2: that._keyString("PlannedIndepRqmt", oHeaderKey)
				});
			}).catch(function (oError) {
				sap.ui.core.BusyIndicator.hide();
				MessageBox.error((oError && (oError.message + " - " + oError.statusText)) || String(oError));
			});
		},

		/* reads the PIR headers (Version Active etc.) of the given PIR keys, 25 per request */
		_readHeaders: function (aPIRs) {
			var oModel = this._getModel();
			var that = this;
			var aChunks = [];
			for (var i = 0; i < aPIRs.length; i += CHUNK) {
				aChunks.push(aPIRs.slice(i, i + CHUNK));
			}
			return Promise.all(aChunks.map(function (aChunk) {
				return new Promise(function (resolve, reject) {
					oModel.read("/PlannedIndepRqmt", {
						filters: [new Filter({
							filters: aChunk.map(function (o) {
								return new Filter({
									filters: that._headerFilters(o),
									and: true
								});
							}),
							and: false
						})],
						success: function (oData) {
							resolve(oData.results);
						},
						error: reject
					});
				});
			})).then(function (aResults) {
				var mHeaders = {};
				[].concat.apply([], aResults).forEach(function (h) {
					mHeaders[pirKey(h)] = h;
				});
				// keep the selection order; a PIR without header (should not happen) keeps the row values
				return aPIRs.map(function (o) {
					return mHeaders[pirKey(o)] || o;
				});
			});
		},

		/* ============================== Edit ============================== */

		onEditPIRPress: function () {
			var aPIRs = this._getSelectedPIRs();
			if (!aPIRs.length) {
				return;
			}
			var that = this;
			var sPeriodType = this._getPeriodIndicator();
			sap.ui.core.BusyIndicator.show(0);
			this._readHeaders(aPIRs).then(function (aHeaders) {
				sap.ui.core.BusyIndicator.hide();
				AppContext.reset();
				AppContext.mode = "EDIT";
				AppContext.PIRData = {
					aContexts: aHeaders,
					periodType: sPeriodType
				};
				that.navigateToEditPIR(aHeaders[aHeaders.length - 1]);
			}).catch(function (oError) {
				sap.ui.core.BusyIndicator.hide();
				MessageBox.error((oError && (oError.message + " - " + oError.statusText)) || String(oError));
			});
		},

		/* ============================== Create ============================== */

		onPressCreatePIR: function () {
			var aPIRs = this._getSelectedPIRs();
			if (aPIRs.length !== 1) {
				// Create copies material / plant / MRP area from exactly one PIR
				MessageBox.information(this._getBundle().getText("CreateSelectOnePIR"));
				return;
			}
			var oSelected = aPIRs[0];
			var oCreateModel = new JSONModel({
				Product: oSelected.Product,
				Plant: oSelected.Plant,
				MRPArea: oSelected.MRPArea,
				version: "00", // old app: version list starts with 00 selected
				versionState: "None",
				verAct: oSelected.PlndIndepRqmtIsActive === "X",
				reqType: oSelected.PlndIndepRqmtType,
				reqPlan: oSelected.RequirementPlan,
				reqPlanState: "None",
				reqSeg: "", // no segment on create (not accepted by the backend)
				reqTypeState: "None",
				versions: [],
				reqTypes: [{
					key: oSelected.PlndIndepRqmtType
				}],
				selected: oSelected
			});

			// requirement types / versions: standard list + value-help set of the service (if any) + existing PIRs
			var mTypes = {},
				mVersions = {};
			REQ_TYPES.forEach(function (t) {
				mTypes[t[0]] = t[1];
			});
			VERSIONS.forEach(function (v) {
				mVersions[v[0]] = v[1];
			});
			if (oSelected.PlndIndepRqmtType && mTypes[oSelected.PlndIndepRqmtType] === undefined) {
				mTypes[oSelected.PlndIndepRqmtType] = "";
			}
			var fnPublish = function () {
				oCreateModel.setProperty("/reqTypes", toListItems(mTypes));
				oCreateModel.setProperty("/versions", toListItems(mVersions));
			};
			fnPublish();
			var oModel = this._getModel();
			var that = this;
			// value helps of ZUI_FTPPLND_INDEP_RQMT_O2_SRV (if the backend adds them) and the types / versions of the
			// existing PIRs of this material are added to the standard lists
			Promise.resolve().then(function () {
				return Promise.all([
					that._readCreateValueHelps(VH_TYPE_SETS, mTypes),
					that._readCreateValueHelps(VH_VERSION_SETS, mVersions),
					new Promise(function (resolve) {
						oModel.read("/PlannedIndepRqmt", {
							filters: [new Filter("Product", FilterOperator.EQ, oSelected.Product), new Filter("Plant", FilterOperator.EQ,
								oSelected.Plant)],
							urlParameters: {
								"$select": "PlndIndepRqmtVersion,PlndIndepRqmtType",
								"$top": 500
							},
							success: function (oData) {
								oData.results.forEach(function (r) {
									if (mVersions[r.PlndIndepRqmtVersion] === undefined) {
										mVersions[r.PlndIndepRqmtVersion] = "";
									}
									if (mTypes[r.PlndIndepRqmtType] === undefined) {
										mTypes[r.PlndIndepRqmtType] = "";
									}
								});
								resolve();
							},
							error: function () {
								resolve();
							}
						});
					})
					]);
			}).then(fnPublish);

			this._getCreateDialog().then(function (oDialog) {
				oDialog.setModel(oCreateModel, "create");
				oDialog.open();
			});
		},

		/* reads the first value-help entity set of aCandidates that exists in the service into mTarget (key -> text) */
		_readCreateValueHelps: function (aCandidates, mTarget) {
			var oModel = this._getModel();
			var oMeta = oModel.getServiceMetadata && oModel.getServiceMetadata();
			var aSets = [];
			try {
				(oMeta.dataServices.schema || []).forEach(function (oSchema) {
					(oSchema.entityContainer || []).forEach(function (oContainer) {
						(oContainer.entitySet || []).forEach(function (oSet) {
							aSets.push(oSet.name);
						});
					});
				});
			} catch (e) {
				aSets = [];
			}
			var oVH = aCandidates.filter(function (c) {
				return aSets.indexOf(c.set) > -1;
			})[0];
			if (!oVH) {
				return Promise.resolve();
			}
			return new Promise(function (resolve) {
				oModel.read("/" + oVH.set, {
					urlParameters: {
						"$top": 500
					},
					success: function (oData) {
						oData.results.forEach(function (r) {
							if (r[oVH.key]) {
								mTarget[r[oVH.key]] = r[oVH.text] || mTarget[r[oVH.key]] || "";
							}
						});
						resolve();
					},
					error: function () {
						resolve();
					}
				});
			});
		},

		_getCreateDialog: function () {
			if (!this._pCreateDialog) {
				this._pCreateDialog = Fragment.load({
					id: this.getView().getId(),
					name: "zns.zfftp.maintainpirs.ext.fragment.CreatePIR",
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this._pCreateDialog;
		},

		onCreatePIRCancel: function () {
			this._getCreateDialog().then(function (oDialog) {
				oDialog.close();
			});
		},

		onReqTypeChange: function (oEvent) {
			oEvent.getSource().getModel("create").setProperty("/reqTypeState", "None");
		},

		onVersionListChange: function (oEvent) {
			var oModel = oEvent.getSource().getModel("create");
			oModel.setProperty("/versionState", "None");
		},

		onLiveChangeInput: function (oEvent) {
			var sValue = oEvent.getParameter("value");
			var oModel = oEvent.getSource().getModel("create");
			oModel.setProperty("/reqPlanState", /^[a-zA-Z0-9äöüÄÖÜß_ -]*$/.test(sValue) ? "None" : "Error");
		},

		onPressCreateEditPIR: function () {
			var that = this;
			this._getCreateDialog().then(function (oDialog) {
				var oModel = oDialog.getModel("create");
				var oData = oModel.getData();
				// selected key ("00", "VSF"); for typed values the code before the text in brackets
				var fnKey = function (sId) {
					var oCombo = that.byId(sId);
					return ((oCombo.getSelectedKey() || oCombo.getValue() || "").trim().split(/[\s(]/)[0]).toUpperCase();
				};
				var sVersion = fnKey("versionListId");
				var sReqType = fnKey("reqTypeListId");
				if (!sVersion) {
					oModel.setProperty("/versionState", "Error");
					return;
				}
				if (/^\d$/.test(sVersion)) {
					sVersion = "0" + sVersion;
				}
				if (!sReqType) {
					oModel.setProperty("/reqTypeState", "Error");
					return;
				}
				AppContext.reset();
				AppContext.mode = "CREATE";
				AppContext.PIRData = {
					aContexts: [oData.selected],
					periodType: that._getPeriodIndicator(),
					version: sVersion,
					reqType: sReqType,
					reqPlan: (oData.reqPlan || "").trim(),
					reqSeg: "",
					verAct: !!oData.verAct
				};
				oDialog.close();
				that.navigateToEditPIR(oData.selected);
			});
		},

		/* ============================== Download Template ============================== */

		/* button "Download Template" -> menu Daily / Weekly / Monthly */
		onDownloadTemplatePress: function (oEvent) {
			var oButton = oEvent.getSource();
			var oBundle = this._getBundle();
			if (!this._oTemplateMenu) {
				this._oTemplateMenu = new sap.m.Menu({
					items: [
						new sap.m.MenuItem({
							text: oBundle.getText("TemplateDaily"),
							icon: "sap-icon://appointment",
							key: "D"
						}),
						new sap.m.MenuItem({
							text: oBundle.getText("TemplateWeekly"),
							icon: "sap-icon://calendar",
							key: "W"
						}),
						new sap.m.MenuItem({
							text: oBundle.getText("TemplateMonthly"),
							icon: "sap-icon://date-time",
							key: "M"
						})
					],
					itemSelected: function (oEvt) {
						this.downloadTemplate(oEvt.getParameter("item").getKey());
					}.bind(this)
				});
				this.getView().addDependent(this._oTemplateMenu);
			}
			this._oTemplateMenu.openBy(oButton);
		},

		/*
		 * Empty CSV template: MaterialID, Plant, MRPArea, Version, ReqType, VersionActive, ReqPlan, ReqSeg, UoM
		 * (columns A-I, same as the old app), then the periods from column J on, from
		 * TEMPLATE_BEFORE periods before the current one to TEMPLATE_AFTER periods after it.
		 * Users change the range directly in the file (add or delete period columns).
		 */
		downloadTemplate: function (sPeriodType) {
			var aPeriods = PeriodUtil.buildRange(sPeriodType, PeriodUtil.TEMPLATE_BEFORE, PeriodUtil.TEMPLATE_AFTER);
			var aLines = [UPLOAD_FIXED_COLUMNS.concat(aPeriods.map(function (p) {
				return p.key;
			})).join(",")];
			downloadCsv(aLines, "PIR_Template_" + {
				D: "Daily",
				W: "Weekly",
				M: "Monthly"
			}[sPeriodType] + ".csv");
		},

		/* ============================== Upload and Edit ============================== */

		uploadfrag: function () {
			if (!this._pUploadDialog) {
				this._pUploadDialog = Fragment.load({
					id: this.getView().getId(),
					name: "zns.zfftp.maintainpirs.ext.fragment.upload",
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this._pUploadDialog;
		},

		onClickUpload: function () {
			var that = this;
			this.uploadfrag().then(function (oDialog) {
				that.byId("idfileUploaderer").clear();
				that.byId("uploadContinueButton").setEnabled(false);
				oDialog.open();
			});
		},

		handleValueChange: function (oEvent) {
			this.byId("uploadContinueButton").setEnabled(!!oEvent.getParameter("newValue"));
		},

		fileSizepopup: function (oEvent) {
			var oBundle = this._getBundle();
			var fSize = oEvent.getParameter("fileSize");
			MessageBox.show(oBundle.getText("FileSizeErrorMsg") + fSize.toFixed(2) + oBundle.getText("FileSizeErrorMsg1"), {
				icon: MessageBox.Icon.ERROR,
				title: oBundle.getText("ErrorFileSizeMsgHeader")
			});
		},

		UploadCancel: function () {
			this.uploadfrag().then(function (oDialog) {
				oDialog.close();
			});
		},

		onUploadPressed: function () {
			var oFileUploader = this.byId("idfileUploaderer");
			var oFile = oFileUploader.oFileUpload && oFileUploader.oFileUpload.files && oFileUploader.oFileUpload.files[0];
			if (!oFile) {
				return;
			}
			var that = this;
			sap.ui.core.BusyIndicator.show(0);
			var oReader = new FileReader();
			oReader.onload = function (e) {
				sap.ui.core.BusyIndicator.hide();
				that.onUploaded(e.target.result);
			};
			oReader.onerror = function () {
				sap.ui.core.BusyIndicator.hide();
				MessageBox.error(that._getBundle().getText("UploadFileNoData"));
			};
			oReader.readAsText(oFile.slice(0, 10 * 1024 * 1024));
		},

		_isGridLayout: function (aHeader) {
			return headerMatches(aHeader[0], GRID_MATERIAL_HEADER) ||
				(headerMatches(aHeader[0], "MaterialID") && headerMatches(aHeader[1], "VersionActive"));
		},

		/* parse the CSV file and open the object page (old: onUploaded) */
		onUploaded: function (sText) {
			var oBundle = this._getBundle();
			var aLines = String(sText || "").replace(/^﻿/, "").split(/\r?\n/);
			var sHeader = aLines[0] || "";
			var sSep = sHeader.indexOf(";") > -1 ? ";" : ",";
			if (sHeader.indexOf(";") === -1 && sHeader.indexOf(",") === -1) {
				MessageBox.error(oBundle.getText("IncorrectCSVFormat"));
				return;
			}
			var aHeader = splitCsvLine(sHeader, sSep).map(function (h) {
				h = h.replace(/[^A-Za-z0-9 ./()]/g, "").trim();
				return h === "Material (MRP Area / Version)" ? "MaterialID" : h;
			});
			// remove empty trailing columns
			while (aHeader.length && !aHeader[aHeader.length - 1]) {
				aHeader.pop();
			}

			// fixed columns: 5-column layout of the object page grid (template) or the old 9-column layout
			var bGridLayout = this._isGridLayout(aHeader);
			var aFixed = bGridLayout ? GRID_FIXED_COLUMNS : UPLOAD_FIXED_COLUMNS;
			for (var i = 0; i < aFixed.length; i++) {
				if ((i > 0 || !bGridLayout) && !headerMatches(aHeader[i], aFixed[i])) {
					MessageBox.error(oBundle.getText("UploadHeaderColumnWrong", [i + 1, aFixed[i], aHeader[i] || oBundle.getText("UploadEmpty"),
						aFixed.join(", ")
					]), {
						title: oBundle.getText("ErrorTitle")
					});
					return;
				}
			}
			// period columns (M01.2026 / W05.2026 / D15.10.2026)
			var oPeriods = PeriodUtil.validatePeriodColumns(aHeader.slice(aFixed.length));
			if (!oPeriods.valid) {
				var sPeriodText = oPeriods.badReason === "none" ? oBundle.getText("UploadNoPeriodColumns") :
					oPeriods.badReason === "tooMany" ? oBundle.getText("UploadTooManyPeriods", [PeriodUtil.MAX_UPLOAD_PERIODS]) :
					oBundle.getText("UploadPeriodColumnWrong", [oPeriods.badColumn, oBundle.getText("UploadPeriodReason_" + oPeriods.badReason)]);
				MessageBox.error(sPeriodText + "\n\n" + oBundle.getText("UploadPeriodColumnsNotValid"), {
					title: oBundle.getText("ErrorTitle")
				});
				return;
			}

			var sNo = oBundle.getText("No");
			var aRows = [];
			var aInvalidMaterial = [];
			var aIncomplete = [];
			var aMandatory = [oBundle.getText("UploadColMaterial"), oBundle.getText("UploadColPlant"), oBundle.getText("UploadColMRPArea"),
				oBundle.getText("UploadColVersion"), oBundle.getText("UploadColReqType")
			];
			for (var l = 1; l < aLines.length; l++) {
				if (!aLines[l] || !aLines[l].replace(new RegExp("[" + sSep + "\\s]", "g"), "")) {
					continue;
				}
				var aCols = splitCsvLine(aLines[l], sSep).map(function (v) {
					return v.replace(/^'/, "").trim(); // '00 -> 00 (Excel text prefix)
				});
				var oKeys, sActive, sPlan, sSeg, sUoM;
				if (bGridLayout) {
					// "FG126 (1010 / 1010 / 00 / LSF)", VersionActive, ReqPlan, ReqSeg, UoM
					oKeys = parseMaterialCell(aCols[0]);
					if (!oKeys) {
						aInvalidMaterial.push(l + 1);
						continue;
					}
					sActive = aCols[1];
					sPlan = aCols[2];
					sSeg = aCols[3];
					sUoM = aCols[4];
				} else {
					// first 5 columns (material, plant, MRP area, version, requirement type) are mandatory
					var aMissing = aMandatory.filter(function (sName, iCol) {
						return !aCols[iCol];
					});
					if (aMissing.length) {
						aIncomplete.push(oBundle.getText("UploadRowMissing", [l + 1, aMissing.join(", ")]));
						continue;
					}
					oKeys = {
						Product: aCols[0].split("\n")[0].trim(),
						Plant: aCols[1],
						MRPArea: aCols[2],
						PlndIndepRqmtVersion: aCols[3],
						PlndIndepRqmtType: aCols[4]
					};
					sActive = aCols[5];
					sPlan = aCols[6];
					sSeg = aCols[7];
					sUoM = aCols[8];
				}
				var sVersion = String(oKeys.PlndIndepRqmtVersion).toUpperCase();
				if (/^\d$/.test(sVersion)) {
					sVersion = "0" + sVersion;
				}
				var oRow = {
					// Excel drops leading zeros of numeric materials (000000000000000508 -> 508): SAP stores them with 18 digits
					Product: /^\d{1,17}$/.test(String(oKeys.Product).trim()) ? ("000000000000000000" + String(oKeys.Product).trim()).slice(-18) :
						String(oKeys.Product).toUpperCase(),
					Plant: String(oKeys.Plant).toUpperCase(),
					MRPArea: String(oKeys.MRPArea).toUpperCase(),
					PlndIndepRqmtVersion: sVersion,
					PlndIndepRqmtType: String(oKeys.PlndIndepRqmtType).toUpperCase(),
					VersionActive: !(sActive === sNo || sActive === "No" || !sActive || sActive === "false"),
					RequirementPlan: sPlan || "",
					RequirementSegment: sSeg || "",
					UoM: sUoM || "",
					quantities: {}
				};
				oPeriods.periods.forEach(function (p) {
					var v = aCols[aFixed.length + p.col];
					oRow.quantities[p.key] = v === undefined ? "" : String(v).trim();
				});
				aRows.push(oRow);
			}

			if (aInvalidMaterial.length) {
				MessageBox.error(oBundle.getText("UploadMaterialCellNotValid", [aInvalidMaterial.join(", ")]), {
					title: oBundle.getText("ErrorTitle")
				});
				return;
			}

			if (aIncomplete.length) {
				MessageBox.error(oBundle.getText("UploadRowsIncomplete") + "\n\n" + aIncomplete.slice(0, 15).join("\n") +
					(aIncomplete.length > 15 ? "\n..." : ""), {
						title: oBundle.getText("ErrorTitle")
					});
				return;
			}

			if (!aRows.length) {
				MessageBox.error(oBundle.getText("UploadNoDataRows"), {
					title: oBundle.getText("ErrorTitle")
				});
				return;
			}

			AppContext.reset();
			AppContext.mode = "UPLOAD";
			AppContext.uploadData = {
				rows: aRows,
				periodType: oPeriods.periodType,
				periods: oPeriods.periods
			};
			this.UploadCancel();
			// old: navigation keys of the first PIR in the system ($top=1), else AOR welcome dialog
			this.navigateToEditPIR(null);
		}
	};
});
