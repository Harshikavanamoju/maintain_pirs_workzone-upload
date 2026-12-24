/*
 * Shared state between the List Report and the "Maintain Quantities per Period" object page.
 * Replaces sap.ui.getCore().AppContext of the previous app (same idea, but a module instead of a global).
 *
 *   mode            "EDIT" | "CREATE" | "UPLOAD"
 *   PIRData         { aContexts (header objects), periodType, version, reqType, reqPlan, reqSeg, verAct }
 *   uploadData      { rows, periodType, periods }       - rows parsed from the CSV file
 *   uploadedKeys    PIR keys of the last upload, used to filter the List Report after navigating back
 *   back            true after leaving the object page
 *   gridController  the materialDetail controller (for the Save / Cancel footer buttons)
 */
sap.ui.define([], function () {
	"use strict";

	var oAppContext = {
		mode: null,
		PIRData: null,
		uploadData: null,
		uploadedKeys: null,
		back: false,
		gridController: null,

		reset: function () {
			this.mode = null;
			this.PIRData = null;
			this.uploadData = null;
		}
	};

	return oAppContext;
});
