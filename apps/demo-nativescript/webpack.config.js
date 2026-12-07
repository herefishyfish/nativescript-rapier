const webpack = require('@nativescript/webpack');
const path = require('path');

module.exports = (env) => {
  webpack.init(env);

  webpack.chainWebpack((config) => {
    config.resolve.alias.set(
      '@herefishyfish/nativescript-rapier3d',
      path.resolve(__dirname, '../../packages/nativescript-rapier3d')
    );
    config.resolve.alias.set(
      '@herefishyfish/nativescript-rapier2d',
      path.resolve(__dirname, '../../packages/nativescript-rapier2d')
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
