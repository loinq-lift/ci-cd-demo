const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

module.exports = [
  js.configs.recommended, // bộ rule bắt lỗi cơ bản của ESLint
  ...tseslint.configs.recommended, // parser + rule TypeScript cho file .ts
  {
    files: ["**/*.js", "**/*.cjs"], // khối này chỉ áp cho JS
    languageOptions: {
      sourceType: "commonjs", // dùng require/module.exports
      globals: {
        // biến có sẵn của Node, để no-undef không báo nhầm
        require: "readonly",
        module: "readonly",
        exports: "writable",
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
      },
    },
    rules: {
      // Best practice
      eqeqeq: "error", // bắt buộc === thay vì ==
      "no-var": "error", // cấm var, dùng let/const
      "prefer-const": "error", // biến không gán lại thì dùng const
      curly: ["error", "multi-line"], // if/for nhiều dòng phải có {}
      "no-eval": "error", // cấm eval (bảo mật)
      "no-implied-eval": "error", // cấm eval ngầm (setTimeout dạng chuỗi)
      "no-shadow": "warn", // biến trùng tên biến ở scope ngoài
      "no-throw-literal": "error", // chỉ throw đối tượng Error
      "consistent-return": "warn", // hàm hoặc luôn return giá trị, hoặc không
      "require-await": "warn", // async mà không có await
      "default-case": "warn", // switch nên có default
      "no-fallthrough": "error", // case rơi xuống case sau mà không break

      // Debug / dọn code
      "no-console": "warn", // console.log bị bỏ sót
      "no-debugger": "error", // debugger bị bỏ sót
      "no-alert": "error", // alert/confirm/prompt

      // Phong cách ES6+
      "prefer-template": "warn", // template string thay vì nối chuỗi
      "prefer-arrow-callback": "warn", // callback dùng arrow function
      "arrow-body-style": "warn", // bỏ {} return thừa trong arrow function
      "object-shorthand": "warn", // { a } thay vì { a: a }
      "prefer-destructuring": "warn", // const [x] = arr thay vì arr[0]
      "no-useless-return": "warn", // return thừa cuối hàm
      "no-useless-concat": "warn", // nối 2 chuỗi literal thừa

      // Độ phức tạp
      complexity: ["warn", 20], // số nhánh tối đa mỗi hàm
      "max-depth": ["warn", 4], // độ lồng if/for tối đa
      "max-params": ["warn", 6], // số tham số tối đa
      "max-lines-per-function": [
        "warn",
        { max: 80, skipBlankLines: true, skipComments: true },
      ], // độ dài hàm
    },
  },
  {
    files: ["**/*.ts"],
    rules: {
      '@typescript-eslint/no-require-imports': 'off', // JS dùng require
      "@typescript-eslint/no-explicit-any": "warn", // hạn chế dùng any
      "@typescript-eslint/no-unused-vars": "warn", // biến/import TS không dùng
    },
  },
  {
    files: ["scripts/**/*.js"],
    rules: { "no-console": "off" }, // script CLI được dùng console
  },
];
