/*
 * "Maintain Quantities per Period" - editable grid on the PlannedIndepRqmtItem object page.
 * Used for the three List Report actions (same as the old app):
 *   EDIT    - selected PIRs, periods from the plan start date
 *   CREATE  - one new PIR (new version / requirement type / plan / segment) of the selected material
 *   UPLOAD  - rows and periods of the uploaded CSV file
 *
 * Service: ZUI_FTPPLND_INDEP_RQMT_O2_SRV
 *   read    GET   PlannedIndepRqmt, PlannedIndepRqmtItem
 *   save    POST  PlannedIndepRqmt (deep insert with to_PlndIndepRqmtItem)      - PIR does not exist yet
 *           PATCH PlannedIndepRqmtItem(...)                                    - period exists
 *           POST  PlannedIndepRqmt(...)/to_PlndIndepRqmtItem                    - new period of an existing PIR
 *           PATCH PlannedIndepRqmt(...)  { PlndIndepRqmtIsActive }             - Version Active changed
 *   All requests of one PIR are in one change set of one $batch, so one failing PIR does not block the others.
 *
 * Not taken over from the old app: Area of Responsibility check before saving (plants "not under your area of
 * responsibility"), the Forecast option of mass maintenance (no forecast entity in this service).
 */
sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/table/Table",
	"sap/ui/table/Column",
	"sap/m/Text",
	"sap/m/Input",
	"sap/m/Switch",
	"sap/m/Label",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/core/Fragment",
	"sap/ui/core/message/Message",
	"sap/ui/core/library",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/ui/model/json/JSONModel",
	"sap/ui/core/format/DateFormat",
	"zns/zfftp/maintainpirs/ext/util/AppContext",
	"zns/zfftp/maintainpirs/ext/util/PeriodUtil"
], function (Controller, Table, Column, Text, Input, Switch, Label, MessageBox, MessageToast, Fragment, Message, coreLibrary, Filter,
	FilterOperator, JSONModel, DateFormat, AppContext, PeriodUtil) {
	"use strict";

	var MessageType = coreLibrary.MessageType;
	var ValueState = coreLibrary.ValueState;
	var NAV_ROUTE = "PlannedIndepRqmtItem/to_PlndIndepRqmt"; // Fiori Elements route of the PIR page that hosts this grid
	var CHUNK = 25; // PIRs per read request (old: threashold = 25)
	/* fixed columns of the grid = columns A-I of the CSV template */
	var GRID_COLUMNS = [
		["MaterialID", "Product", "TemplateColMaterialToolTip", "9rem"],
		["Plant", "Plant", "TemplateColPlantToolTip", "4.5rem"],
		["MRPArea", "MRPArea", "TemplateColMRPAreaToolTip", "5.5rem"],
		["Version", "PlndIndepRqmtVersion", "TemplateColVersionToolTip", "4.5rem"],
		["ReqType", "PlndIndepRqmtType", "TemplateColReqTypeToolTip", "4.5rem"],
		["VersionActive", null, "VersionActive", "7rem"],
		["ReqPlan", "RequirementPlan", "MaterialDetailTableColumnToolTipRequirementPlan", "5.5rem"],
		["ReqSeg", "RequirementSegment", "MaterialDetailTableColumnToolTipRequirementSegment", "5.5rem"],
		["UoM", "UoM", "MaterialDetailTableColumnToolTipUnitOfMeasure", "3.8rem"]
	];
	var FIXED_COLUMNS = GRID_COLUMNS.length;
	var MESSAGE_TARGET = "/pirGrid/"; // marks the quantity messages of this grid in the MessageManager

	var oIsoDate = DateFormat.getDateInstance({
		pattern: "yyyy-MM-dd"
	});

	function keyOf(o) {
		return [o.Product, o.Plant, o.MRPArea, o.PlndIndepRqmtVersion, o.PlndIndepRqmtType, o.RequirementPlan || "", o.RequirementSegment || ""]
			.join("|");
	}

	function headerKey(o) {
		return {
			Product: o.Product,
			Plant: o.Plant,
			MRPArea: o.MRPArea,
			PlndIndepRqmtType: o.PlndIndepRqmtType,
			PlndIndepRqmtVersion: o.PlndIndepRqmtVersion,
			RequirementPlan: o.RequirementPlan || "",
			RequirementSegment: o.RequirementSegment || ""
		};
	}

	function headerFilter(o) {
		var k = headerKey(o);
		return new Filter({
			filters: Object.keys(k).map(function (p) {
				return new Filter(p, FilterOperator.EQ, k[p]);
			}),
			and: true
		});
	}

	function toQtyString(v) {
		if (v === null || v === undefined || v === "") {
			return "";
		}
		var n = Number(v);
		return isNaN(n) ? String(v) : String(n);
	}

	return Controller.extend("zns.zfftp.maintainpirs.ext.controller.materialDetail", {

		/* ============================== init / routing ============================== */

		onInit: function () {
			AppContext.gridController = this;
			this.saveHeaderData = []; // kept for compatibility with the old naming: list of changed cells
			this._oGridModel = new JSONModel({
				mode: null,
				title: "",
				startDate: oIsoDate.format(new Date()),
				rowCount: 0,
				periodType: "M",
				periods: [],
				rows: []
			});
			this.getView().setModel(this._oGridModel, "grid");
			this.getView().setModel(sap.ui.getCore().getMessageManager().getMessageModel(), "message");

			var oRouter = sap.ui.core.UIComponent.getRouterFor(this);
			if (oRouter && oRouter.getRoute(NAV_ROUTE)) {
				oRouter.getRoute(NAV_ROUTE).attachPatternMatched(this._onRouteMatched, this);
			}
			this.onNavtoDetailPressed();
		},

		_onRouteMatched: function () {
			this.onNavtoDetailPressed();
		},

		_getBundle: function () {
			return this.getOwnerComponent().getModel("@i18n").getResourceBundle();
		},

		_getModel: function () {
			return this.getOwnerComponent().getModel();
		},

		_setDirty: function (bDirty) {
			this._bDirty = bDirty;
			if (sap.ushell && sap.ushell.Container && sap.ushell.Container.setDirtyFlag) {
				sap.ushell.Container.setDirtyFlag(bDirty);
			}
		},

		isDirty: function () {
			return !!this._bDirty;
		},

		/* entry point: builds the grid for the current mode (old: onNavtoDetailPressed) */
		onNavtoDetailPressed: function () {
			var sMode = AppContext.mode;
			if (!sMode) {
				// page opened without the List Report (e.g. browser refresh): go back
				window.history.go(-1);
				return;
			}
			if (this._sLoadedFor === AppContext && this._sLoadedMode === sMode && this._oLoadedData === (AppContext.PIRData || AppContext.uploadData)) {
				return; // same navigation, already loaded
			}
			this._sLoadedFor = AppContext;
			this._sLoadedMode = sMode;
			this._oLoadedData = AppContext.PIRData || AppContext.uploadData;

			this._removeGridMessages();
			this._setDirty(false);
			this.saveHeaderData = [];
			this.arrDuplicates = [];

			this._oGridModel.setProperty("/mode", sMode);
			this._oGridModel.setProperty("/startDate", oIsoDate.format(new Date()));

			if (sMode === "UPLOAD") {
				this.displayUploadData();
			} else if (sMode === "CREATE") {
				this.prepareFilterforCreatePIRData();
			} else {
				this.prepareDataforTable();
			}
		},

		onChangePlanStartDate: function (oEvent) {
			var oDP = oEvent.getSource();
			if (!oEvent.getParameter("valid")) {
				oDP.setValueState(ValueState.Error);
				oDP.setValueStateText(this._getBundle().getText("ErrorMessageInvalidDate"));
				this._bInvalidDate = true;
				return;
			}
			oDP.setValueState(ValueState.None);
			this._bInvalidDate = false;
			var that = this;
			var fnReload = function () {
				that._removeGridMessages();
				that._setDirty(false);
				if (AppContext.mode === "CREATE") {
					that.prepareFilterforCreatePIRData();
				} else {
					that.prepareDataforTable();
				}
			};
			if (this.isDirty()) {
				MessageBox.warning(this._getBundle().getText("UnSavedDataMessageBack"), {
					actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
					onClose: function (sAction) {
						if (sAction === MessageBox.Action.OK) {
							fnReload();
						}
					}
				});
			} else {
				fnReload();
			}
		},

		_getStartDate: function () {
			var oDate = oIsoDate.parse(this._oGridModel.getProperty("/startDate") || "");
			return oDate || new Date();
		},

		/* ============================== load data ============================== */

		/* EDIT: selected PIRs */
		prepareDataforTable: function () {
			var oPIRData = AppContext.PIRData;
			var sPeriodType = oPIRData.periodType || "M";
			var aPeriods = PeriodUtil.buildPeriods(sPeriodType, this._getStartDate());
			var aRows = oPIRData.aContexts.map(function (h) {
				return this._newRow(h, h.PlndIndepRqmtIsActive === "X", true);
			}.bind(this));
			this._loadItems(aRows, sPeriodType, aPeriods).then(function () {
				return this._fillMissingUoM(aRows);
			}.bind(this)).then(function () {
				this.displayTableData(aRows, sPeriodType, aPeriods);
			}.bind(this)).catch(function () {
				// error already shown by _loadItems
			});
		},

		/* unit of measure for PIRs without items in the shown periods: from any item of the PIR */
		_fillMissingUoM: function (aRows) {
			var oModel = this._getModel();
			return Promise.all(aRows.filter(function (r) {
				return !r.UoM;
			}).map(function (r) {
				return new Promise(function (resolve) {
					oModel.read("/PlannedIndepRqmtItem", {
						filters: [headerFilter(r)],
						urlParameters: {
							"$top": 1,
							"$select": "UnitOfMeasure"
						},
						success: function (d) {
							r.UoM = (d.results && d.results[0] && d.results[0].UnitOfMeasure) || "";
							resolve();
						},
						error: function () {
							resolve();
						}
					});
				});
			}));
		},

		/* CREATE: one new PIR of the selected material */
		prepareFilterforCreatePIRData: function () {
			var oPIRData = AppContext.PIRData;
			var oSel = oPIRData.aContexts[0];
			var sPeriodType = oPIRData.periodType || "M";
			var aPeriods = PeriodUtil.buildPeriods(sPeriodType, this._getStartDate());
			var oHeader = {
				Product: oSel.Product,
				Plant: oSel.Plant,
				MRPArea: oSel.MRPArea,
				PlndIndepRqmtVersion: oPIRData.version,
				PlndIndepRqmtType: oPIRData.reqType,
				RequirementPlan: oPIRData.reqPlan,
				RequirementSegment: oPIRData.reqSeg
			};
			var oRow = this._newRow(oHeader, oPIRData.verAct, false);
			var that = this;
			var oModel = this._getModel();
			this._setBusy(true);
			// does this PIR already exist? then it is maintained like in Edit (old app: backend returned its items)
			var fnHeaderRead = function (oData) {
					// only an exact match of all 7 key fields counts: the backend may ignore some filters and return
					// another PIR of the material (then MERGE / item POST fail with "non-existing PIR")
					var sWanted = keyOf(oHeader);
					var oExisting = ((oData && oData.results) || []).filter(function (h) {
						return keyOf(h) === sWanted;
					})[0];
					oRow._exists = !!oExisting;
					oRow._origActive = oExisting ? oExisting.PlndIndepRqmtIsActive === "X" : null;
					var pUoM = new Promise(function (resolve) {
						// unit of measure from the selected PIR (a new PIR has no items yet)
						oModel.read("/PlannedIndepRqmtItem", {
							filters: [headerFilter(oSel)],
							urlParameters: {
								"$top": 1,
								"$select": "UnitOfMeasure"
							},
							success: function (d) {
								resolve(d.results && d.results[0] && d.results[0].UnitOfMeasure);
							},
							error: function () {
								resolve("");
							}
						});
					});
					Promise.all([pUoM, oExisting ? that._loadItems([oRow], sPeriodType, aPeriods) : Promise.resolve()]).then(function (a) {
						oRow.UoM = oRow.UoM || a[0] || "";
						that.displayTableData([oRow], sPeriodType, aPeriods);
						// old app: CreateFlag -> the whole row counts as changed
						oRow._activeChanged = oExisting ? oRow.VersionActive !== oRow._origActive : true;
						that._setDirty(true);
					}).catch(function () {
						// error already shown by _loadItems
					});
				};
			oModel.read("/PlannedIndepRqmt", {
				filters: [headerFilter(oHeader)],
				urlParameters: {
					"$top": 100
				},
				success: fnHeaderRead,
				error: function (oError) {
					if (that._isNotFoundError(oError)) {
						that._removeNotFoundMessages();
						fnHeaderRead({
							results: []
						});
						return;
					}
					that._setBusy(false);
					that._showRequestError(oError);
				}
			});
		},


		/* UPLOAD: rows of the CSV file; existing PIRs and periods are read to know what to create or update */
		displayUploadData: function () {
			var oUpload = AppContext.uploadData;
			var sPeriodType = oUpload.periodType;
			var aPeriods = oUpload.periods;
			var aRows = oUpload.rows.map(function (u) {
				var oRow = this._newRow(u, u.VersionActive, false);
				oRow.UoM = u.UoM;
				aPeriods.forEach(function (p) {
					oRow.q[p.key] = u.quantities[p.key] !== undefined ? u.quantities[p.key] : "";
				});
				oRow._uploaded = true;
				return oRow;
			}.bind(this));

			// duplicates (same PIR key more than once in the file) are not saved - like the old app
			var mCount = {};
			aRows.forEach(function (r) {
				mCount[keyOf(r)] = (mCount[keyOf(r)] || 0) + 1;
			});
			this.arrDuplicates = Object.keys(mCount).filter(function (k) {
				return mCount[k] > 1;
			});

			var that = this;
			this._setBusy(true);
			this._readHeaders(aRows).then(function (mHeaders) {
				aRows.forEach(function (r) {
					var h = mHeaders[keyOf(r)];
					r._exists = !!h;
					r._origActive = h ? h.PlndIndepRqmtIsActive === "X" : null;
				});
				return that._loadItems(aRows.filter(function (r) {
					return r._exists;
				}), sPeriodType, aPeriods, true);
			}).then(function () {
				aRows.forEach(function (r) {
					r._activeChanged = !r._exists || r.VersionActive !== r._origActive;
				});
				return that._fillMissingUoM(aRows);
			}).then(function () {
				that.displayTableData(aRows, sPeriodType, aPeriods);
				that._addDuplicateMessages();
				that.onChange();
			}).catch(function (oError) {
				that._setBusy(false);
				that._showRequestError(oError);
			});
		},

		_newRow: function (h, bActive, bExists) {
			return {
				MaterialID: h.Product + "\n (" + h.Plant + " / " + h.MRPArea + " / " + h.PlndIndepRqmtVersion + " / " + h.PlndIndepRqmtType + ")",
				Product: h.Product,
				Plant: h.Plant,
				MRPArea: h.MRPArea,
				PlndIndepRqmtVersion: h.PlndIndepRqmtVersion,
				PlndIndepRqmtType: h.PlndIndepRqmtType,
				RequirementPlan: h.RequirementPlan || "",
				RequirementSegment: h.RequirementSegment || "",
				VersionActive: !!bActive,
				UoM: "",
				q: {}, // quantities per period column key
				_items: {}, // existing items per period column key -> quantity
				_dirty: {}, // changed period column keys
				_exists: bExists,
				_origActive: bExists ? !!bActive : null,
				_activeChanged: false
			};
		},

		_readHeaders: function (aRows) {
			var oModel = this._getModel();
			var aChunks = [];
			for (var i = 0; i < aRows.length; i += CHUNK) {
				aChunks.push(aRows.slice(i, i + CHUNK));
			}
			var that = this;
			// "PIR cannot be found" (PPH_FCDM/032) = no such PIR yet -> empty result (see _loadItems)
			var fnReadChunk = function (aChunk) {
				return new Promise(function (resolve, reject) {
					oModel.read("/PlannedIndepRqmt", {
						filters: [new Filter({
							filters: aChunk.map(headerFilter),
							and: false
						})],
						success: function (oData) {
							resolve(oData.results || []);
						},
						error: function (oError) {
							if (!that._isNotFoundError(oError)) {
								reject(oError);
								return;
							}
							that._removeNotFoundMessages();
							if (aChunk.length === 1) {
								resolve([]);
								return;
							}
							Promise.all(aChunk.map(function (r) {
								return fnReadChunk([r]);
							})).then(function (aParts) {
								resolve([].concat.apply([], aParts));
							}, reject);
						}
					});
				});
			};
			return Promise.all(aChunks.map(fnReadChunk)).then(function (aResults) {
				var m = {};
				aResults.forEach(function (a) {
					a.forEach(function (h) {
						m[keyOf(h)] = h;
					});
				});
				return m;
			});
		},

		/*
		 * Reads the items of the rows for the given periods (old: transposeData).
		 * The old service returned one record per period, also for periods without quantity;
		 * ZUI_FTPPLND_INDEP_RQMT_O2_SRV only returns existing items, so the periods are generated in the UI.
		 */
		_loadItems: function (aRows, sPeriodType, aPeriods, bKeepValues) {
			var oModel = this._getModel();
			var that = this;
			if (!aRows.length || !aPeriods.length) {
				return Promise.resolve();
			}
			var mRows = {};
			aRows.forEach(function (r) {
				mRows[keyOf(r)] = r;
				if (!bKeepValues) {
					aPeriods.forEach(function (p) {
						r.q[p.key] = "";
					});
				}
			});
			var aChunks = [];
			for (var i = 0; i < aRows.length; i += CHUNK) {
				aChunks.push(aRows.slice(i, i + CHUNK));
			}
			this._setBusy(true);
			// The backend answers "PIR cannot be found" (400, PPH_FCDM/032) instead of an empty list when no item
			// matches. That means "no quantities in these periods yet": treated as an empty result. If a chunk of
			// several PIRs fails that way, each PIR is read on its own so the others still get their quantities.
			var fnReadChunk = function (aChunk) {
				return new Promise(function (resolve, reject) {
					oModel.read("/PlannedIndepRqmtItem", {
						filters: [new Filter({
							filters: [
								new Filter({
									filters: aChunk.map(headerFilter),
									and: false
								}),
								new Filter("PeriodType", FilterOperator.EQ, sPeriodType),
								new Filter("PlndIndepRqmtPeriod", FilterOperator.BT, aPeriods[0].period, aPeriods[aPeriods.length - 1].period)
							],
							and: true
						})],
						urlParameters: {
							"$orderby": "Product,Plant,PlndIndepRqmtPeriod asc"
						},
						success: function (oData) {
							resolve(oData.results || []);
						},
						error: function (oError) {
							if (!that._isNotFoundError(oError)) {
								reject(oError);
								return;
							}
							that._removeNotFoundMessages();
							if (aChunk.length === 1) {
								resolve([]);
								return;
							}
							Promise.all(aChunk.map(function (r) {
								return fnReadChunk([r]);
							})).then(function (aParts) {
								resolve([].concat.apply([], aParts));
							}, reject);
						}
					});
				});
			};
			return Promise.all(aChunks.map(fnReadChunk)).then(function (aResults) {
				aResults.forEach(function (aItems) {
					aItems.forEach(function (it) {
						var r = mRows[keyOf(it)];
						if (!r) {
							return;
						}
						var sKey = PeriodUtil.toColumnKey(it.PeriodType, it.PlndIndepRqmtPeriod);
						r._items[sKey] = toQtyString(it.PlannedQuantity);
						if (!bKeepValues) {
							r.q[sKey] = toQtyString(it.PlannedQuantity);
						}
						r.UoM = r.UoM || it.UnitOfMeasure;
					});
				});
			}).catch(function (oError) {
				that._setBusy(false);
				that._showRequestError(oError);
				throw oError;
			});
		},

		/* ============================== grid ============================== */

		/* backend error "Planned Independent Requirement cannot be found" (PPH_FCDM/032) */
		_isNotFoundError: function (oError) {
			var sText = (oError && (oError.responseText || oError.message)) || "";
			var iStatus = Number(oError && oError.statusCode);
			return (iStatus === 400 || iStatus === 404) && (/PPH_FCDM\/032/.test(sText) || /cannot be found/i.test(sText));
		},

		/* the OData model puts the "not found" answer into the message manager - it is not an error for the user */
		_removeNotFoundMessages: function () {
			var oMM = sap.ui.getCore().getMessageManager();
			var aRemove = oMM.getMessageModel().getData().filter(function (m) {
				return m.code === "PPH_FCDM/032" || /PPH_FCDM\/032/.test(m.code || "");
			});
			if (aRemove.length) {
				oMM.removeMessages(aRemove);
			}
		},

		/* error of a read request: message box with the backend text */
		_showRequestError: function (oError) {
			var oBundle = this._getBundle();
			var aTexts = [];
			try {
				aTexts = this._parseError(oError) || [];
			} catch (e) {
				aTexts = [];
			}
			if (!aTexts.length) {
				aTexts = [(oError && (oError.message || oError.statusText)) || ""];
			}
			MessageBox.error(aTexts.join("\n"), {
				title: oBundle.getText("ErrorTitle") || "Error"
			});
		},

		_setBusy: function (bBusy) {
			var oPanel = this.byId("detailTable_panel");
			if (oPanel) {
				oPanel.setBusy(bBusy);
			}
		},

		/* builds the sap.ui.table.Table (old: displayTableData + createTableColumnTemplate) */
		displayTableData: function (aRows, sPeriodType, aPeriods) {
			var oBundle = this._getBundle();
			this._setBusy(false);

			if (AppContext.mode !== "UPLOAD") {
				aRows.sort(function (a, b) {
					return a.MaterialID > b.MaterialID ? 1 : (a.MaterialID < b.MaterialID ? -1 : 0);
				});
			}
			this._oGridModel.setProperty("/periodType", sPeriodType);
			this._oGridModel.setProperty("/periods", aPeriods);
			this._oGridModel.setProperty("/rows", aRows);
			this._oGridModel.setProperty("/rowCount", aRows.length);
			this._oGridModel.setProperty("/title", oBundle.getText("MaterialDetailTableTitle") + " (" + aRows.length + ")");

			if (this.detailTable) {
				this.detailTable.destroy();
			}
			var iVisibleRows = Math.max(3, Math.min(aRows.length, Math.floor((window.innerHeight - 330) / 49)));
			this.detailTable = new Table({
				selectionMode: "None",
				visibleRowCount: iVisibleRows,
				fixedColumnCount: FIXED_COLUMNS,
				enableColumnFreeze: true,
				rows: "{grid>/rows}"
			});
			GRID_COLUMNS.forEach(function (c) {
				this.detailTable.addColumn(this.createTableColumnTemplate(c[0]));
			}.bind(this));
			aPeriods.forEach(function (p) {
				this.detailTable.addColumn(this.createTableColumnTemplate(p.key));
			}.bind(this));
			this.byId("detailTable_panel").insertItem(this.detailTable, 1);

			// validate all values (old: done in onAfterRendering for uploads)
			aRows.forEach(function (r, idx) {
				aPeriods.forEach(function (p) {
					this._validateCell(idx, p.key, r.q[p.key], true);
				}.bind(this));
			}.bind(this));
		},

		createTableColumnTemplate: function (sColumn) {
			var oBundle = this._getBundle();
			var that = this;
			var sLabel, sWidth, oTemplate, sTooltip, sAlign = "Begin";

			var oFixed = GRID_COLUMNS.filter(function (c) {
				return c[0] === sColumn && c[1];
			})[0];
			if (oFixed) {
				// same header as the CSV template column
				sLabel = oFixed[0];
				sTooltip = oBundle.getText(oFixed[2]);
				sWidth = oFixed[3];
				oTemplate = new Text({
					text: "{grid>" + oFixed[1] + "}",
					wrapping: false
				});
			} else if (sColumn === "VersionActive") {
				sLabel = "VersionActive";
				sTooltip = oBundle.getText("VersionActive");
				sWidth = "7rem";
				oTemplate = new Switch({
					state: "{grid>VersionActive}",
					customTextOn: oBundle.getText("Yes"),
					customTextOff: oBundle.getText("No"),
					change: function (oEvent) {
						var oRow = oEvent.getSource().getBindingContext("grid").getObject();
						oRow._activeChanged = !oRow._exists || oRow.VersionActive !== oRow._origActive;
						that._setDirty(true);
					}
				});
			} else {
				// period column, e.g. M01.2026 / W05.2026 / D15.10.2026
				sLabel = sColumn;
				sTooltip = PeriodUtil.tooltip(sColumn, oBundle);
				sWidth = sColumn.charAt(0) === "D" ? "7rem" : "6rem";
				sAlign = "End";
				oTemplate = new Input({
					value: "{grid>q/" + sColumn + "}",
					textAlign: "End",
					valueState: "{= ${grid>_err/" + sColumn + "} ? 'Error' : 'None' }",
					valueStateText: "{grid>_err/" + sColumn + "}",
					liveChange: function (oEvent) {
						var oCtx = oEvent.getSource().getBindingContext("grid");
						var iRow = parseInt(oCtx.getPath().split("/").pop(), 10);
						var sValue = oEvent.getParameter("value");
						oCtx.getObject().q[sColumn] = sValue;
						that.storeEditedData(iRow, sColumn);
						that._validateCell(iRow, sColumn, sValue);
					}
				});
			}
			return new Column({
				label: new Label({
					text: sLabel,
					tooltip: sTooltip
				}),
				template: oTemplate,
				width: sWidth,
				hAlign: sAlign,
				tooltip: sTooltip
			});
		},

		/* remembers a changed cell (old: storeEditedData) */
		storeEditedData: function (iRow, sColumn) {
			var oRow = this._oGridModel.getProperty("/rows/" + iRow);
			oRow._dirty[sColumn] = true;
			this._setDirty(true);
		},

		/* upload: every cell of the file is saved (old: onChange collected all values) */
		onChange: function () {
			var aRows = this._oGridModel.getProperty("/rows");
			var aPeriods = this._oGridModel.getProperty("/periods");
			aRows.forEach(function (r) {
				aPeriods.forEach(function (p) {
					r._dirty[p.key] = true;
				});
			});
			this._setDirty(true);
		},

		/* ============================== quantity validation ============================== */

		/* returns the error text for a quantity or "" (old: validateQuantityValue + handleErrorMessage) */
		_quantityError: function (sValue) {
			var oBundle = this._getBundle();
			if (sValue === "" || sValue === null || sValue === undefined) {
				return "";
			}
			var s = String(sValue).trim();
			if (/^-/.test(s)) {
				return oBundle.getText("ErrorMessageNegativeQuantity");
			}
			if (!/^\d*([.,]\d*)?$/.test(s) || s === "." || s === ",") {
				return oBundle.getText("ErrorMessageExpQuantity");
			}
			var aParts = s.replace(",", ".").split(".");
			if (aParts[0].replace(/^0+(?=\d)/, "").length > 10) {
				return oBundle.getText("ErrorMessageDecimal");
			}
			if (aParts[1] && aParts[1].length > 3) {
				return oBundle.getText("ErrorMessageFraction");
			}
			return "";
		},

		_validateCell: function (iRow, sColumn, sValue, bNoRefresh) {
			var sError = this._quantityError(sValue);
			var sPath = "/rows/" + iRow + "/_err/" + sColumn;
			var oRow = this._oGridModel.getProperty("/rows/" + iRow);
			oRow._err = oRow._err || {};
			var sOld = oRow._err[sColumn] || "";
			if (sOld === sError) {
				return;
			}
			if (bNoRefresh) {
				oRow._err[sColumn] = sError;
			} else {
				this._oGridModel.setProperty(sPath, sError);
			}
			var oMM = sap.ui.getCore().getMessageManager();
			var sTarget = MESSAGE_TARGET + iRow + "/" + sColumn;
			oMM.getMessageModel().getData().filter(function (m) {
				return m.target === sTarget;
			}).forEach(function (m) {
				oMM.removeMessages(m);
			});
			if (sError) {
				oMM.addMessages(new Message({
					type: MessageType.Error,
					message: sError,
					description: oRow.Product + " (" + oRow.Plant + " / " + oRow.MRPArea + " / " + oRow.PlndIndepRqmtVersion + " / " + oRow.PlndIndepRqmtType +
						") - " + sColumn,
					additionalText: oRow.Product + " - " + sColumn,
					target: sTarget,
					processor: this._oGridModel
				}));
			}
			this._updateErrorButton();
		},

		_hasQuantityErrors: function () {
			return sap.ui.getCore().getMessageManager().getMessageModel().getData().filter(function (m) {
				return m.target && m.target.indexOf(MESSAGE_TARGET) === 0;
			}).length;
		},

		_removeGridMessages: function () {
			sap.ui.getCore().getMessageManager().removeAllMessages();
			this._updateErrorButton();
		},

		_updateErrorButton: function () {
			if (AppContext.objectPageController) {
				AppContext.objectPageController.updateErrorButton();
			}
		},

		_addDuplicateMessages: function () {
			var oBundle = this._getBundle();
			var oMM = sap.ui.getCore().getMessageManager();
			(this.arrDuplicates || []).forEach(function (k) {
				var a = k.split("|");
				var sText = a[0] + " (" + a[1] + " / " + a[2] + " / " + a[3] + " / " + a[4] + ") : " + oBundle.getText("DuplicateEntryMessage");
				oMM.addMessages(new Message({
					type: MessageType.Error,
					message: sText,
					description: sText
				}));
			});
			this._updateErrorButton();
		},

		/* ============================== mass maintenance ============================== */

		onMassEditPressed: function () {
			if (this._hasQuantityErrors()) {
				this._warnInvalidEntries();
				return;
			}
			var aRows = this._oGridModel.getProperty("/rows");
			var oMassModel = new JSONModel({
				periods: this._oGridModel.getProperty("/periods"),
				selectedPeriods: [],
				option: "enter",
				quantity: "",
				quantityState: "None",
				quantityStateText: "",
				refRow: "0",
				rows: aRows.map(function (r, i) {
					return {
						index: String(i),
						text: r.MaterialID.replace("\n", "")
					};
				})
			});
			var that = this;
			if (!this._pMassDialog) {
				this._pMassDialog = Fragment.load({
					id: this.getView().getId(),
					name: "zns.zfftp.maintainpirs.ext.fragment.MassEditDialog",
					controller: this
				}).then(function (oDialog) {
					that.getView().addDependent(oDialog);
					return oDialog;
				});
			}
			this._pMassDialog.then(function (oDialog) {
				oDialog.setModel(oMassModel, "mass");
				oDialog.open();
			});
		},

		onPressOk: function () {
			var that = this;
			var oBundle = this._getBundle();
			this._pMassDialog.then(function (oDialog) {
				var oMass = oDialog.getModel("mass");
				var d = oMass.getData();
				if (!d.selectedPeriods.length) {
					MessageToast.show(oBundle.getText("MassSelectPeriodError"));
					return;
				}
				var aRows = that._oGridModel.getProperty("/rows");
				if (d.option === "enter") {
					var sErr = that._quantityError(d.quantity) || (d.quantity === "" ? oBundle.getText("ErrorMessageForInvalidValueFormat") : "");
					if (sErr) {
						oMass.setProperty("/quantityState", "Error");
						oMass.setProperty("/quantityStateText", sErr);
						return;
					}
				}
				var oRef = aRows[parseInt(d.refRow, 10)];
				aRows.forEach(function (r, iRow) {
					d.selectedPeriods.forEach(function (sKey) {
						var v = d.option === "ref" ? (oRef.q[sKey] || "") : toQtyString(String(d.quantity).replace(",", "."));
						r.q[sKey] = v;
						r._dirty[sKey] = true;
						that._validateCell(iRow, sKey, v, true);
					});
				});
				that._oGridModel.refresh(true);
				that._setDirty(true);
				MessageToast.show(oBundle.getText(d.option === "ref" ? "MassChangeButtonReferenceOK" : "MassChangeButtonEnterOk"));
				oDialog.close();
			});
		},

		onMassCancel: function () {
			this._pMassDialog.then(function (oDialog) {
				oDialog.close();
			});
		},

		_warnInvalidEntries: function () {
			var oBundle = this._getBundle();
			MessageBox.warning(oBundle.getText(this._hasQuantityErrors() === 1 ? "InvalidEntryMessage" : "InvalidEntryMessageMultiple"), {
				actions: [MessageBox.Action.OK],
				emphasizedAction: MessageBox.Action.OK
			});
		},

		/* ============================== download (CSV in the upload format) ============================== */

		onDownloadButtonPressed: function () {
			var that = this;
			var oBundle = this._getBundle();
			if (this._hasQuantityErrors()) {
				this._warnInvalidEntries();
				return;
			}
			if (this.isDirty()) {
				MessageBox.warning(oBundle.getText("unsavedDataMessageDownload"), {
					actions: [oBundle.getText("ActionButtonUnSaveDataDownload"), MessageBox.Action.CANCEL],
					emphasizedAction: oBundle.getText("ActionButtonUnSaveDataDownload"),
					onClose: function (sAction) {
						if (sAction !== MessageBox.Action.CANCEL) {
							that.getTableDownloadData();
						}
					}
				});
			} else {
				this.getTableDownloadData();
			}
		},

		getTableDownloadData: function () {
			var oBundle = this._getBundle();
			var aPeriods = this._oGridModel.getProperty("/periods");
			var aRows = this._oGridModel.getProperty("/rows");
			var sSep = ",";
			var fnEsc = function (v) {
				v = v === null || v === undefined ? "" : String(v);
				return /[",;\n]/.test(v) ? "\"" + v.replace(/"/g, "\"\"") + "\"" : v;
			};
			// same layout as the List Report template and the old app: columns A-I, periods from column J
			var aLines = [
				["MaterialID", "Plant", "MRPArea", "Version", "ReqType", "VersionActive", "ReqPlan", "ReqSeg", "UoM"].concat(aPeriods.map(function (p) {
					return p.key;
				})).join(sSep)
			];
			aRows.forEach(function (r) {
				aLines.push([r.Product, r.Plant, r.MRPArea, r.PlndIndepRqmtVersion, r.PlndIndepRqmtType, oBundle.getText(r.VersionActive ? "Yes" : "No"),
					r.RequirementPlan, r.RequirementSegment, r.UoM
				].concat(aPeriods.map(function (p) {
					return r._items[p.key] !== undefined ? r._items[p.key] : "";
				})).map(fnEsc).join(sSep));
			});
			var oBlob = new Blob(["﻿" + aLines.join("\r\n")], {
				type: "text/csv;charset=utf-8"
			});
			var sUrl = URL.createObjectURL(oBlob);
			var oLink = document.createElement("a");
			oLink.href = sUrl;
			oLink.download = "PIRs_" + this._oGridModel.getProperty("/periodType") + "_" + oIsoDate.format(new Date()) + ".csv";
			document.body.appendChild(oLink);
			oLink.click();
			document.body.removeChild(oLink);
			setTimeout(function () {
				URL.revokeObjectURL(sUrl);
			}, 1000);
		},

		/* ============================== save ============================== */

		/*
		 * Body of a new period (POST .../to_PlndIndepRqmtItem and the items of a deep insert).
		 * Only period, period type and quantity: the header keys come from the PIR in the URI / the parent entity.
		 * The backend rejects key fields in this body (they are not creatable, e.g. "Property 'RequirementSegment' is invalid").
		 */
		_buildItemBody: function (oPeriod, sQty) {
			return {
				PlndIndepRqmtPeriod: oPeriod.period,
				PeriodType: oPeriod.periodType,
				PlannedQuantity: toQtyString(String(sQty).replace(",", ".")) || "0"
			};
		},

		/* full key of a period (used to address an existing period with MERGE) */
		_buildItem: function (oRow, oPeriod, sQty) {
			var o = headerKey(oRow);
			o.PlndIndepRqmtPeriod = oPeriod.period;
			o.PeriodType = oPeriod.periodType;
			o.PlannedQuantity = toQtyString(String(sQty).replace(",", ".")) || "0";
			return o;
		},

		onPressSave: function () {
			var oBundle = this._getBundle();
			var that = this;
			if (this._hasQuantityErrors()) {
				this._warnInvalidEntries();
				return;
			}
			if (this._bInvalidDate) {
				MessageBox.warning(oBundle.getText("InvalidEntryMessage"));
				return;
			}

			var oModel = this._getModel();
			var aRows = this._oGridModel.getProperty("/rows");
			var aPeriods = this._oGridModel.getProperty("/periods");
			var sGroup = "pirSave";
			var aDeferred = oModel.getDeferredGroups();
			if (aDeferred.indexOf(sGroup) === -1) {
				oModel.setDeferredGroups(aDeferred.concat([sGroup]));
			}

			var mDuplicates = {};
			(this.arrDuplicates || []).forEach(function (k) {
				mDuplicates[k] = true;
			});

			var aJobs = []; // one entry per PIR that is saved
			var bCreateWithoutQty = false;

			aRows.forEach(function (oRow, iRow) {
				if (mDuplicates[keyOf(oRow)]) {
					return;
				}
				var aRequests = [];
				var sChangeSet = "pir" + iRow;

				if (!oRow._exists) {
					// new PIR -> deep insert with all periods that have a quantity
					var aItems = aPeriods.filter(function (p) {
						var v = oRow.q[p.key];
						return v !== "" && v !== undefined && Number(String(v).replace(",", ".")) !== 0;
					}).map(function (p) {
						return that._buildItemBody(p, oRow.q[p.key]);
					});
					if (!aItems.length) {
						if (AppContext.mode === "CREATE") {
							bCreateWithoutQty = true;
						}
						return;
					}
					var oHeader = headerKey(oRow);
					// the backend rejects RequirementSegment on create ("Property 'RequirementSegment' is invalid");
					// without segment it is created with an empty segment (tested in /IWFND/GW_CLIENT: 201)
					if (!oHeader.RequirementSegment) {
						delete oHeader.RequirementSegment;
					}
					oHeader.PlndIndepRqmtIsActive = oRow.VersionActive ? "X" : "";
					oHeader.to_PlndIndepRqmtItem = aItems;
					aRequests.push({
						type: "create",
						path: "/PlannedIndepRqmt",
						data: oHeader
					});
				} else {
					var sHeaderPath = oModel.createKey("/PlannedIndepRqmt", headerKey(oRow));
					aPeriods.forEach(function (p) {
						if (!oRow._dirty[p.key]) {
							return;
						}
						var v = oRow.q[p.key];
						var bHasValue = v !== "" && v !== undefined;
						if (oRow._items[p.key] !== undefined) {
							// existing period: update (empty = 0, like the old app)
							var sNew = bHasValue ? toQtyString(String(v).replace(",", ".")) : "0";
							if (Number(sNew) !== Number(oRow._items[p.key])) {
								aRequests.push({
									type: "update",
									path: oModel.createKey("/PlannedIndepRqmtItem", that._buildItem(oRow, p, "0")),
									data: {
										PlannedQuantity: sNew
									}
								});
							}
						} else if (bHasValue && Number(String(v).replace(",", ".")) !== 0) {
							// new period of an existing PIR
							aRequests.push({
								type: "create",
								path: sHeaderPath + "/to_PlndIndepRqmtItem",
								data: that._buildItemBody(p, v)
							});
						}
					});
					if (oRow._activeChanged) {
						aRequests.push({
							type: "update",
							path: sHeaderPath,
							data: {
								PlndIndepRqmtIsActive: oRow.VersionActive ? "X" : ""
							}
						});
					}
				}
				if (aRequests.length) {
					aJobs.push({
						row: oRow,
						changeSet: sChangeSet,
						requests: aRequests,
						errors: []
					});
				}
			});

			if (bCreateWithoutQty && !aJobs.length) {
				MessageBox.information(oBundle.getText("CreateNeedsQuantity"));
				return;
			}
			if (!aJobs.length) {
				MessageBox.information(oBundle.getText("SaveNoModificationMessage"), {
					actions: MessageBox.Action.CLOSE
				});
				return;
			}

			// remove old backend messages, keep the quantity / duplicate messages
			var oMM = sap.ui.getCore().getMessageManager();
			oMM.getMessageModel().getData().filter(function (m) {
				return m.technical || m.persistent || (m.target === "" && m.processor === oModel);
			}).forEach(function (m) {
				oMM.removeMessages(m);
			});

			aJobs.forEach(function (oJob) {
				oJob.requests.forEach(function (oReq) {
					var mParams = {
						groupId: sGroup,
						changeSetId: oJob.changeSet,
						success: function () {},
						error: function (oError) {
							oJob.errors.push(that._parseError(oError));
						}
					};
					if (oReq.type === "create") {
						oModel.create(oReq.path, oReq.data, mParams);
					} else {
						mParams.merge = true;
						oModel.update(oReq.path, oReq.data, mParams);
					}
				});
			});

			this._setBusy(true);
			var oBusy = new sap.m.BusyDialog({
				text: oBundle.getText("savingStatusText")
			});
			oBusy.open();
			oModel.submitChanges({
				groupId: sGroup,
				success: function () {
					// per-request callbacks have run; evaluate per PIR
					setTimeout(function () {
						oBusy.close();
						oBusy.destroy();
						that._afterSave(aJobs);
					}, 0);
				},
				error: function (oError) {
					oBusy.close();
					oBusy.destroy();
					that._setBusy(false);
					MessageBox.error(oBundle.getText("PIRNotSavedText") + "\n" + that._parseError(oError).join("\n"), {
						title: oBundle.getText("ErrorTitle")
					});
				}
			});
		},

		_parseError: function (oError) {
			var aTexts = [];
			try {
				var o = JSON.parse(oError.responseText);
				var aDetails = (o.error.innererror && o.error.innererror.errordetails) || [];
				aDetails.forEach(function (d) {
					if (d.message && aTexts.indexOf(d.message) === -1 && d.severity !== "info") {
						aTexts.push(d.message);
					}
				});
				if (!aTexts.length && o.error.message) {
					aTexts.push(o.error.message.value || o.error.message);
				}
			} catch (e) {
				aTexts.push((oError && (oError.message || oError.statusText)) || String(oError));
			}
			return aTexts;
		},

		_afterSave: function (aJobs) {
			var oBundle = this._getBundle();
			var oMM = sap.ui.getCore().getMessageManager();
			var aFailed = [],
				aSaved = [];
			aJobs.forEach(function (oJob) {
				var oRow = oJob.row;
				if (oJob.errors.length) {
					aFailed.push(oRow);
					var sPir = oRow.Product + " (" + oRow.Plant + " / " + oRow.MRPArea + " / " + oRow.PlndIndepRqmtVersion + " / " + oRow.PlndIndepRqmtType +
						")";
					var aUnique = [];
					oJob.errors.forEach(function (a) {
						a.forEach(function (t) {
							if (aUnique.indexOf(t) === -1) {
								aUnique.push(t);
							}
						});
					});
					aUnique.forEach(function (t) {
						oMM.addMessages(new Message({
							type: MessageType.Error,
							message: sPir + " " + t,
							description: t
						}));
					});
				} else {
					aSaved.push(oRow);
					// the saved values are now the backend state
					oRow._exists = true;
					oRow._origActive = oRow.VersionActive;
					oRow._activeChanged = false;
					Object.keys(oRow._dirty).forEach(function (k) {
						var v = oRow.q[k];
						if (v !== "" && v !== undefined) {
							oRow._items[k] = toQtyString(String(v).replace(",", "."));
						} else if (oRow._items[k] !== undefined) {
							oRow._items[k] = "0";
						}
					});
					oRow._dirty = {};
				}
			});
			this._setBusy(false);
			this._updateErrorButton();
			this._getModel().refresh(true);

			var bErrors = aFailed.length > 0 || (this.arrDuplicates || []).length > 0;
			this.errMaterials = bErrors;
			if (!aFailed.length) {
				this._setDirty(false);
			}
			if (AppContext.mode === "UPLOAD") {
				// old: materialPassed -> the List Report shows these PIRs after navigating back
				AppContext.uploadedKeys = aSaved.map(function (r) {
					var k = headerKey(r);
					k.PeriodType = this._oGridModel.getProperty("/periodType");
					return k;
				}.bind(this));
			}
			if (aFailed.length) {
				MessageToast.show(oBundle.getText("NotAllPIRSSaved"));
			} else {
				MessageToast.show(oBundle.getText("SaveSuccessMessage"));
			}
		},

		/* ============================== cancel / back ============================== */

		onCancel: function (oSource) {
			var that = this;
			var oBundle = this._getBundle();
			if (this.isDirty()) {
				if (!this._pCancelPopover) {
					this._pCancelPopover = Fragment.load({
						id: this.getView().getId(),
						name: "zns.zfftp.maintainpirs.ext.fragment.CancelPopOver",
						controller: this
					}).then(function (oPopover) {
						that.getView().addDependent(oPopover);
						return oPopover;
					});
				}
				this._pCancelPopover.then(function (oPopover) {
					oPopover.openBy(oSource);
				});
			} else if (AppContext.mode === "UPLOAD" && this.errMaterials) {
				MessageBox.warning(oBundle.getText("uploadUnSavedMaterialMessage"), {
					actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL],
					onClose: function (sAction) {
						if (sAction !== MessageBox.Action.CANCEL) {
							that._navBack();
						}
					}
				});
			} else {
				this._navBack();
			}
		},

		onPressDiscard: function () {
			var that = this;
			this._pCancelPopover.then(function (oPopover) {
				oPopover.close();
				that._navBack();
			});
		},

		_navBack: function () {
			this._setDirty(false);
			AppContext.back = true;
			this._sLoadedMode = null;
			AppContext.mode = null;
			window.history.go(-1);
		}
	});
});
