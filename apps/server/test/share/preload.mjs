/**
 * Loaded into a program under test before its own code (`node --import`): whatever it wants from
 * the internet comes from a stand-in on this computer. Nothing in the program itself knows of
 * this, so what is tested is what people run, and no test can reach the real thing by mistake.
 *
 * `TANDEM_TEST_INTERNET` is JSON: `port` of the stand-in (https, for every name there is), `log`,
 * a file that gets a line for each name that is looked up, and `unknown`, how many times our own
 * resolver says that a name does not exist before it knows it.
 */
import { appendFileSync } from 'node:fs';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const { port, log, unknown = 0 } = JSON.parse(process.env.TANDEM_TEST_INTERNET);
const isHere = (host) => host === undefined || host === 'localhost' || /^127\.|^::1$/.test(host);
const note = (line) => appendFileSync(log, `${line}\n`);

let refusals = unknown;
dns.promises.Resolver.prototype.resolve4 = async function resolve4(name) {
  note(`own ${name} at ${this.getServers().join(' ')}`);
  if (refusals-- > 0) throw Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
  return ['127.0.0.1'];
};
dns.promises.Resolver.prototype.resolve6 = async function resolve6(name) {
  throw Object.assign(new Error(`queryAaaa ENODATA ${name}`), { code: 'ENODATA' });
};
const { lookup } = dns;
dns.lookup = (name, options, callback) => {
  if (isHere(name)) return lookup(name, options, callback);
  note(`system ${name}`);
  const done = callback ?? options;
  if (options?.all) return done(null, [{ address: '127.0.0.1', family: 4 }]);
  return done(null, '127.0.0.1', 4);
};

const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function connectHere(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof options === 'object' && options !== null && options.path == null && !isHere(options.host)) {
    options.port = port;
    if (net.isIP(options.host)) options.host = '127.0.0.1';
  }
  return connect.apply(this, args);
};
syncBuiltinESMExports();
