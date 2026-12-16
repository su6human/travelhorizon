'use strict';

/*
 * Writes the API description (lib/openapi.js) to swagger.json and swagger.yaml
 * in the repository root, so the Swagger spec can be read on GitHub or imported
 * into Swagger Editor / Postman.  Run: npm run swagger
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const spec = require('../lib/openapi.js');

const SITE = 'https://travelhorizon-1-nc9v.onrender.com';

function buildExport() {
  return {
    ...spec,
    servers: [
      { url: SITE, description: 'Продакшен (Render)' },
      { url: 'http://localhost:3000', description: 'Локальный запуск (npm start)' }
    ]
  };
}

function render() {
  const doc = buildExport();
  return {
    json: `${JSON.stringify(doc, null, 2)}\n`,
    yaml: `# TravelHorizon API — OpenAPI 3.0 (Swagger)\n# Generated from lib/openapi.js by "npm run swagger". Live UI: ${SITE}/api/docs/\n${yaml.dump(doc, { lineWidth: 120, noRefs: true })}`
  };
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const out = render();
  fs.writeFileSync(path.join(root, 'swagger.json'), out.json);
  fs.writeFileSync(path.join(root, 'swagger.yaml'), out.yaml);
  console.log('Wrote swagger.json and swagger.yaml');
}

module.exports = { render };
