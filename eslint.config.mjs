import js from '@eslint/js';
import globals from 'globals';
export default [js.configs.recommended, {files:['src/main/resources/static/js/*.js','src/main/resources/static/browser-extension/*.js'],languageOptions:{globals:{...globals.browser,chrome:'readonly'}}}, {files:['verification/*.mjs','src/main/resources/account-runtime/*.mjs'],languageOptions:{globals:{...globals.node,...globals.browser}}}, {files:['server/*.mjs','test/*.mjs'],languageOptions:{globals:{...globals.node}}}, {files:['test/integration.test.mjs'],languageOptions:{globals:{document:'readonly'}}}];
