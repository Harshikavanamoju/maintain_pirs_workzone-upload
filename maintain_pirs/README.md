## Application Details
|               |
| ------------- |
|**Generation Date and Time**<br>Mon Dec 21 2026 13:01:31 GMT+0000 (Coordinated Universal Time)|
|**App Generator**<br>SAP Fiori Application Generator|
|**App Generator Version**<br>1.34.0|
|**Generation Platform**<br>SAP Business Application Studio|
|**Template Used**<br>List Report Page V2|
|**Service Type**<br>SAP System (ABAP On-Premise)|
|**Service URL**<br>http://saps4hana:44300/sap/opu/odata/sap/ZUI_FTPPLND_INDEP_RQMT_O2_SRV|
|**Module Name**<br>maintain_pirs|
|**Application Title**<br>Maintain PIRs - Daily, Weekly, Monthly  |
|**Namespace**<br>zns.zfftp|
|**UI5 Theme**<br>sap_horizon|
|**UI5 Version**<br>1.120.14|
|**Enable TypeScript**<br>False|
|**Add Eslint configuration**<br>True, see https://www.npmjs.com/package/@sap-ux/eslint-plugin-fiori-tools#rules for the eslint rules.|
|**Main Entity**<br>PlannedIndepRqmtItem|
|**Navigation Entity**<br>to_PlndIndepRqmt|

## maintain_pirs

An SAP Fiori application.

### Starting the generated app

-   This app has been generated using the SAP Fiori tools - App Generator, as part of the SAP Fiori tools suite.  To launch the generated application, run the following from the generated application root folder:

```
    npm start
```

- It is also possible to run the application using mock data that reflects the OData Service URL supplied during application generation.  In order to run the application with Mock Data, run the following from the generated app root folder:

```
    npm run start-mock
```

#### Pre-requisites:

1. Active NodeJS LTS (Long Term Support) version and associated supported NPM version.  (See https://nodejs.org)



---

## Maintain PIRs - what was added (PIR upload functions on ZUI_FTPPLND_INDEP_RQMT_O2_SRV)

Same functions as the old PIR Upload Program (zns.zf_ftp.pir_upload_program), without any Area of Responsibility (AOR) logic, plus Daily periods.

### Pages
| Page | Opened by | Content |
|---|---|---|
| List Report (PlannedIndepRqmtItem) | app start | Filters and columns as generated; Create, Upload and Edit, Download Template, Edit |
| Period detail (PlannedIndepRqmtItem) | row arrow | Header: Plant, MRP Area, Version, Period Indicator, Planned Quantity. General Information: Basic Data, Requirement, Period, Changes. Button Edit |
| Maintain Quantities per Period (PlannedIndepRqmt, route PlannedIndepRqmtItem/to_PlndIndepRqmt) | Edit, Create, Upload and Edit, Edit on the detail page | Grid with the CSV template columns MaterialID, Plant, MRPArea, Version, ReqType, VersionActive, ReqPlan, ReqSeg, UoM + one column per period; Mass Maintenance, CSV download, Save, Cancel |

### Filters
Material, Plant, MRP Area (generated) and two custom filters that send the service's own properties:
- Period Indicator: dropdown Monthly / Weekly / Daily -> `PeriodType eq 'M'|'W'|'D'`
- Last Change Date: calendar (date range) -> `LastChangeDate ge ... and LastChangeDate le ...`

### CSV template
Download Template -> Daily / Weekly / Monthly: blank file, columns A-I as above, periods from column J,
2 periods before today to 50 after (`TEMPLATE_BEFORE` / `TEMPLATE_AFTER` in `webapp/ext/util/PeriodUtil.js`).
Period headers: `D15.01.2027`, `W03.2027`, `M01.2027`.

### Backend calls on Save (one $batch, one change set per PIR)
- new PIR: `POST PlannedIndepRqmt` with `to_PlndIndepRqmtItem` (deep insert); items carry only period, period type and quantity; an empty RequirementSegment is left out (the backend rejects it on create; tested: 201)
- changed period: `MERGE PlannedIndepRqmtItem(...)` `{PlannedQuantity}` (empty cell = 0, like the old app). The backend requires If-Match (ETag); UI5 sends it from the data read before saving (tested: 204)
- new period of an existing PIR: `POST PlannedIndepRqmt(...)/to_PlndIndepRqmtItem` with only `{PlndIndepRqmtPeriod, PeriodType, PlannedQuantity}` (the backend rejects key fields in this body; tested in /IWFND/GW_CLIENT: 201)
- Version Active changed: `MERGE PlannedIndepRqmt(...)` `{PlndIndepRqmtIsActive}`

### Files
- `webapp/ext/controller/ListReportExt.controller.js` - filters, Create, Upload and Edit, Download Template, Edit
- `webapp/ext/controller/materialDetail.controller.js` + `ext/view/materialDetail.view.xml` - edit grid
- `webapp/ext/controller/ObjectPageExt.controller.js` - Edit on the detail page; Save / Cancel / errors on the grid page
- `webapp/ext/util/PeriodUtil.js` (periods D/W/M), `ext/util/AppContext.js` (state between pages)
- `webapp/ext/fragment/*` - filters, Create dialog, upload dialog, mass maintenance, messages
- `webapp/localService/mainService/data/*.json` - mock data (`npm run start-mock`)

## Deployment to SAP Build Work Zone (Cloud Foundry)

The project is set up as an HTML5 application with a managed approuter (mta.yaml, xs-app.json, xs-security.json,
ui5-deploy.yaml, `sap.cloud` and the launchpad inbound `ZMaintainPIRs-display` in manifest.json).
A ready-built archive is included: `mta_archives/zns-zfftp-maintainpirs_0.0.1.mtar`.

### Prerequisites in the BTP subaccount
1. Destination **`S4BasicAuthXAD201_BAS`** (the name used in xs-app.json), pointing to the S/4 system through the Cloud Connector:
   - Type HTTP, Proxy Type OnPremise, URL `http://saps4hana:44300` (virtual host of the Cloud Connector)
   - Additional properties: `sap-client = 201`, `HTML5.DynamicDestination = true`, `WebIDEEnabled = true`, `WebIDEUsage = odata_abap`
   - Authentication: BasicAuthentication works; for user-based saving use PrincipalPropagation
     (otherwise all changes are made with the technical user of the destination)
2. Cloud Connector: the path `/sap/opu/odata/` is exposed for that virtual host.
3. You are Space Developer in the Cloud Foundry space.

### Deploy
- From BAS: `npm install`, `npm run build:mta`, then `cf login` and `npm run deploy`
  (or right-click `mta_archives/zns-zfftp-maintainpirs_0.0.1.mtar` > Deploy MTA Archive)
- Or with the included archive directly: `cf deploy mta_archives/zns-zfftp-maintainpirs_0.0.1.mtar`

### Add to Work Zone
1. Site Manager > Channel Manager > "HTML5 Apps" content provider > Refresh.
2. Content Manager > Content Explorer > HTML5 Apps > add **Maintain PIRs** to "My Content".
3. Assign the app to a group/catalog and a role, assign the role to the site and to the users.
4. Open the site: tile "Maintain PIRs – Daily, Weekly, Monthly".

Undeploy: `npm run undeploy`.

## Optional: deployment to the ABAP repository (on-premise launchpad)

1. `npm install`
2. Open `ui5-deploy-abap.yaml` and set:
   - `app.name` – BSP application name (Z…, max. 15 characters), default `ZFTP_MAINTPIRS`
   - `app.package` – ABAP package (default `$TMP` for a local test)
   - `app.transport` – transport request (empty for `$TMP`)
   - `target` – already set to `http://saps4hana:44300`, client `201`, destination `S4BasicAuthXAD201_BAS`
3. `npm run deploy-abap-test` (dry run), then `npm run deploy-abap`
4. Launchpad: create a target mapping for semantic object `ZMaintainPIRs`, action `display`, UI5 component `zns.zfftp.maintainpirs`,
   BSP `ZFTP_MAINTPIRS`, and a tile; assign it to a catalog / role.
5. Users need authorization for the OData service `ZUI_FTPPLND_INDEP_RQMT_O2_SRV` (activated in /IWFND/MAINT_SERVICE) and for PIR changes.

Alternative without BAS deploy: run `npm run build` and upload the zipped `dist` folder with report `/UI5/UI5_REPOSITORY_LOAD` (SE38).


## Create dialog: requirement types and versions
The service has no value-help sets for requirement type and version, so the dialog shows the standard values
(BSF, LSF, VSE, VSEP, VSF, VSFB with texts; versions 00, 01, 02) plus the types / versions of existing PIRs
of the material. If an entity set `I_PlndIndepRqmtTypeValHelp` (or `PlannedIndepRqmtType`) / `PlannedIndepRqmtVersion`
is added to the service, the dialog reads it automatically. The lists are in `REQ_TYPES` / `VERSIONS` at the top of
`webapp/ext/controller/ListReportExt.controller.js`.
