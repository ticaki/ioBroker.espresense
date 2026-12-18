// ioBroker eslint configuration for the admin custom components (React/TypeScript)
import config from '@iobroker/eslint-config';

export default [
    ...config,
    {
        ignores: ['.__mf__temp/', 'build/', 'node_modules/', '*.config.mjs', 'copy-to-admin.mjs'],
    },
    {
        rules: {
            'jsdoc/require-jsdoc': 'off',
            'jsdoc/require-param': 'off',
            'jsdoc/require-param-description': 'off',
            'jsdoc/require-returns-description': 'off',
            'jsdoc/require-returns-check': 'off',
        },
    },
];
