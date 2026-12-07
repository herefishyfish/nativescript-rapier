const webpack = require('@nativescript/webpack');
const path = require('path');

module.exports = (env) => {
  webpack.init(env);

  webpack.chainWebpack((config) => {
    config.resolve.alias.set(
      'nativescript-rapier',
      path.resolve(__dirname, '../../packages/nativescript-rapier')
    );

    config.resolve.merge({
      fallback: {
        util: path.resolve(__dirname, 'src/shims/util.js'),
        path: false,
      },
    });
  });

  return webpack.resolveConfig();
};
