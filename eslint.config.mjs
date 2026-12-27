// ioBroker eslint template configuration file for js and ts files
// Please note that esm or react based modules need additional modules loaded.
import config from '@iobroker/eslint-config';

export default [
    ...config,

    {
        // specify files to exclude from linting here
        ignores: [
            '.dev-server/',
            '.claude/',
            'src-admin/',
            'admin/custom/',
            '.docs/',
            '.vscode/',
            '*.test.js', 
            'test/**/*.js', 
            '*.config.mjs', 
            'build', 
            'admin/build', 
            'admin/words.js',
            'admin/admin.d.ts',
            '**/adapter-config.d.ts'     
        ] 
    },

    {
        // you may disable some 'jsdoc' warnings - but using jsdoc is highly recommended
        // as this improves maintainability. jsdoc warnings will not block buiuld process.
        rules: {
            "require-await": "off",
            "@typescript-eslint/require-await": "error",
            'jsdoc/require-jsdoc': 'off',
        },
    },

    {
        // the widgets for vis are plain browser scripts without type information
        files: ['widgets/**/*.js'],
        languageOptions: {
            globals: { document: 'readonly', ResizeObserver: 'readonly' },
        },
        rules: {
            '@typescript-eslint/require-await': 'off',
            // written for the old browsers of wall tablets
            'prefer-template': 'off',
            'no-var': 'off',
            'jsdoc/require-param': 'off',
        },
    },
    
];