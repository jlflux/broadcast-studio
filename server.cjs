// Entry file for hosts whose Node launcher only loads CommonJS (it uses
// require()). It starts the real server, server.js, which is an ES module.
// On Hostinger, set the app's entry file to server.cjs if server.js won't start.
import('./server.js').catch(error => {
  console.error(error);
  process.exit(1);
});
