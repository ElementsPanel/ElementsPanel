## 基础要求

- 不要运行 dev 服务器
- 如果要往 i18n 添加新文本，请为 i18n 文件夹内所有不同的语言文件都添加一份
- i18n 键名要全大写，且为 `TXT_CODE_`开头
- 没有明确要求，不能更改版本号
- 在有明确要求的情况下不要更新 `common` 和 `frontend` 的版本号，这两个包不会上传到 npm
- 不要随随便便一些小改动就加 Test
- 注释统一英文，且要精简
- 全站 Vuetify 弹窗标题统一使用 `<VCard :title="t('xxx')">` 形式
- 要保证 .github 文件夹内的 `webpack.yml` Workflow 能跑通
