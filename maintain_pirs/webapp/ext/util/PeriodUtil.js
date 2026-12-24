/*
 * Period helper for Planned Independent Requirements (PIRs).
 *
 * Supports the three period types of ZUI_FTPPLND_INDEP_RQMT_O2_SRV:
 *   M = Monthly  backend period "YYYYMM"    column key "M01.2026"
 *   W = Weekly   backend period "YYYYWW"    column key "W05.2026"   (ISO 8601 weeks)
 *   D = Daily    backend period "YYYYMMDD"  column key "D15.10.2026"
 *
 * The column keys for Monthly and Weekly are the same as in the previous app,
 * so CSV files downloaded from / uploaded to the old app keep working.
 */
sap.ui.define([], function () {
	"use strict";

	function pad(n, len) {
		var s = String(n);
		while (s.length < (len || 2)) {
			s = "0" + s;
		}
		return s;
	}

	function utcDate(y, m, d) {
		return new Date(Date.UTC(y, m, d));
	}

	var PeriodUtil = {

		PERIOD_TYPES: ["M", "W", "D"],

		/* Number of periods shown in the edit grid (one year for M and W, like the old app). */
		HORIZON: {
			M: 12,
			W: 52,
			D: 90
		},

		/* Template download: periods before / after the current period */
		TEMPLATE_BEFORE: 2,
		TEMPLATE_AFTER: 50,

		/* Maximum number of period columns accepted in an uploaded CSV file */
		MAX_UPLOAD_PERIODS: 1000,

		/* ISO 8601 week of a date -> { year, week } */
		isoWeek: function (oDate) {
			var d = utcDate(oDate.getFullYear(), oDate.getMonth(), oDate.getDate());
			var day = d.getUTCDay() || 7;
			d.setUTCDate(d.getUTCDate() + 4 - day);
			var yearStart = utcDate(d.getUTCFullYear(), 0, 1);
			var week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
			return {
				year: d.getUTCFullYear(),
				week: week
			};
		},

		/* Monday (local date) of ISO week <week> of <year> */
		isoWeekStart: function (year, week) {
			var jan4 = new Date(year, 0, 4);
			var day = jan4.getDay() || 7;
			var monday = new Date(year, 0, 4 - day + 1);
			monday.setDate(monday.getDate() + (week - 1) * 7);
			return monday;
		},

		weeksInYear: function (year) {
			return PeriodUtil.isoWeek(new Date(year, 11, 28)).week;
		},

		/* First day of the period that contains oDate */
		periodStart: function (sPeriodType, oDate) {
			if (sPeriodType === "M") {
				return new Date(oDate.getFullYear(), oDate.getMonth(), 1);
			}
			if (sPeriodType === "W") {
				var w = PeriodUtil.isoWeek(oDate);
				return PeriodUtil.isoWeekStart(w.year, w.week);
			}
			return new Date(oDate.getFullYear(), oDate.getMonth(), oDate.getDate());
		},

		/* Date -> backend period string */
		toBackendPeriod: function (sPeriodType, oDate) {
			if (sPeriodType === "M") {
				return oDate.getFullYear() + pad(oDate.getMonth() + 1);
			}
			if (sPeriodType === "W") {
				var w = PeriodUtil.isoWeek(oDate);
				return w.year + pad(w.week);
			}
			return oDate.getFullYear() + pad(oDate.getMonth() + 1) + pad(oDate.getDate());
		},

		/* Backend period ("202601") + type -> column key ("M01.2026") */
		toColumnKey: function (sPeriodType, sPeriod) {
			sPeriod = String(sPeriod);
			if (sPeriodType === "M" || sPeriodType === "W") {
				return sPeriodType + sPeriod.substr(4, 2) + "." + sPeriod.substr(0, 4);
			}
			return "D" + sPeriod.substr(6, 2) + "." + sPeriod.substr(4, 2) + "." + sPeriod.substr(0, 4);
		},

		/*
		 * Column key -> { periodType, period, date } or null if the key is not a valid period column.
		 */
		parseColumnKey: function (sKey) {
			if (!sKey) {
				return null;
			}
			sKey = String(sKey).trim();
			var m;
			if ((m = /^M(\d{2})\.(\d{4})$/.exec(sKey))) {
				var month = parseInt(m[1], 10);
				if (month < 1 || month > 12) {
					return null;
				}
				return {
					periodType: "M",
					period: m[2] + m[1],
					date: new Date(parseInt(m[2], 10), month - 1, 1)
				};
			}
			if ((m = /^W(\d{2})\.(\d{4})$/.exec(sKey))) {
				var year = parseInt(m[2], 10),
					week = parseInt(m[1], 10);
				if (week < 1 || week > PeriodUtil.weeksInYear(year)) {
					return null;
				}
				return {
					periodType: "W",
					period: m[2] + m[1],
					date: PeriodUtil.isoWeekStart(year, week)
				};
			}
			if ((m = /^D(\d{2})\.(\d{2})\.(\d{4})$/.exec(sKey))) {
				var oDate = new Date(parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10));
				if (oDate.getDate() !== parseInt(m[1], 10) || oDate.getMonth() !== parseInt(m[2], 10) - 1) {
					return null;
				}
				return {
					periodType: "D",
					period: m[3] + m[2] + m[1],
					date: oDate
				};
			}
			return null;
		},

		isPeriodColumn: function (sKey) {
			return PeriodUtil.parseColumnKey(sKey) !== null;
		},

		/* Start of the next period */
		addPeriods: function (sPeriodType, oDate, n) {
			var d = new Date(oDate.getTime());
			if (sPeriodType === "M") {
				return new Date(d.getFullYear(), d.getMonth() + n, 1);
			}
			if (sPeriodType === "W") {
				d.setDate(d.getDate() + 7 * n);
				return d;
			}
			d.setDate(d.getDate() + n);
			return d;
		},

		/*
		 * List of consecutive periods starting with the period that contains oStartDate.
		 * Returns [{ key: "M01.2026", period: "202601", periodType: "M", date: Date }]
		 */
		buildPeriods: function (sPeriodType, oStartDate, iCount) {
			var aPeriods = [];
			var oDate = PeriodUtil.periodStart(sPeriodType, oStartDate);
			iCount = iCount || PeriodUtil.HORIZON[sPeriodType];
			for (var i = 0; i < iCount; i++) {
				var sPeriod = PeriodUtil.toBackendPeriod(sPeriodType, oDate);
				aPeriods.push({
					key: PeriodUtil.toColumnKey(sPeriodType, sPeriod),
					period: sPeriod,
					periodType: sPeriodType,
					date: oDate
				});
				oDate = PeriodUtil.addPeriods(sPeriodType, oDate, 1);
			}
			return aPeriods;
		},

		/*
		 * Periods from <iBefore> periods before the current period to <iAfter> periods after it,
		 * e.g. ("D", 2, 50) = 2 days ago ... today ... 50 days ahead (53 periods).
		 */
		buildRange: function (sPeriodType, iBefore, iAfter, oToday) {
			var oStart = PeriodUtil.addPeriods(sPeriodType, PeriodUtil.periodStart(sPeriodType, oToday || new Date()), -(iBefore || 0));
			return PeriodUtil.buildPeriods(sPeriodType, oStart, (iBefore || 0) + 1 + (iAfter || 0));
		},

		/*
		 * Validates the period columns of an uploaded file.
		 * They must be valid keys of one period type, each only once. Gaps are allowed, because users
		 * add or delete columns in the downloaded template.
		 * Returns { valid, periodType, periods[] } with the periods in date order (col = column in the file).
		 */
validatePeriodColumns: function (aKeys) {
			var result = {
				valid: false,
				periodType: null,
				periods: []
			};
			if (!aKeys || aKeys.length === 0 || aKeys.length > PeriodUtil.MAX_UPLOAD_PERIODS) {
				result.badReason = !aKeys || aKeys.length === 0 ? "none" : "tooMany";
				return result;
			}
			var mSeen = {};
			var aPeriods = [];
			// tolerant to "m01.2027", " M01.2027 " (Excel / manual edits)
			var aNorm = aKeys.map(function (k) {
				return String(k).replace(/\s/g, "").toUpperCase();
			});
			// day columns: the template writes D<day>.<month>.<year>. Files from other sources (US Excel) may use
			// D<month>.<day>.<year>: if a 2nd number is > 12 and no 1st number is, the whole file is month.day.
			var reDay = /^D(\d{2})\.(\d{2})\.(\d{4})$/;
			var bFirstOver12 = aNorm.some(function (k) {
				var m = reDay.exec(k);
				return m && parseInt(m[1], 10) > 12;
			});
			var bSecondOver12 = aNorm.some(function (k) {
				var m = reDay.exec(k);
				return m && parseInt(m[2], 10) > 12;
			});
			if (bSecondOver12 && !bFirstOver12) {
				aNorm = aNorm.map(function (k) {
					var m = reDay.exec(k);
					return m ? "D" + m[2] + "." + m[1] + "." + m[3] : k;
				});
				result.monthFirst = true;
			}
			for (var i = 0; i < aKeys.length; i++) {
				var sKey = aNorm[i];
				var p = PeriodUtil.parseColumnKey(sKey);
				// every column must be a valid period of the same type, and only once
				if (!p || (result.periodType && p.periodType !== result.periodType) || mSeen[sKey]) {
					result.badColumn = String(aKeys[i]);
					result.badReason = !p ? "invalid" : (mSeen[sKey] ? "duplicate" : "mixed");
					return result;
				}
				result.periodType = p.periodType;
				mSeen[sKey] = true;
				aPeriods.push({
					key: sKey,
					period: p.period,
					periodType: p.periodType,
					date: p.date,
					col: i // position in the file (after the fixed columns)
				});
			}
			// shown in date order, even if the user moved columns around
			aPeriods.sort(function (x, y) {
				return x.date - y.date;
			});
			result.valid = true;
			result.periods = aPeriods;
			return result;
		},

		/* Tooltip for a period column, e.g. "January 2026", "Week 5 2026", "Thu, Oct 15, 2026" */
		tooltip: function (sKey, oBundle) {
			var p = PeriodUtil.parseColumnKey(sKey);
			if (!p) {
				return sKey;
			}
			if (p.periodType === "M") {
				var aMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
				return oBundle.getText("ToolTipMonthName" + aMonths[p.date.getMonth()]) + " " + p.date.getFullYear();
			}
			if (p.periodType === "W") {
				return oBundle.getText("ToolTipPeriodWeekName") + " " + parseInt(p.period.substr(4, 2), 10) + " " + p.period.substr(0, 4);
			}
			return oBundle.getText("ToolTipPeriodDayName") + " " + p.date.toLocaleDateString(undefined, {
				weekday: "short",
				year: "numeric",
				month: "short",
				day: "numeric"
			});
		},

		pad: pad
	};

	return PeriodUtil;
});
