const custom = Symbol.for('nodejs.util.inspect.custom');

function inspect(value) {
  return String(value);
}
inspect.custom = custom;

module.exports = {
  inspect,
};
