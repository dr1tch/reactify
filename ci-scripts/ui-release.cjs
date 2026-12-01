const { publishToNpm } = require("./release-utils.cjs")

// `ui` is the Vue 2 line (1.x, "latest"), `ui-vue3` the Vue 3 line (2.x, "next").
const packageName = process.argv[2] || "ui"

// In CI the workflow already decided this line changed, and pushes the pin commit.
publishToNpm(packageName, true, Boolean(process.env.CI), false).catch(
  (error) => {
    console.error(`Error during publishing packages/${packageName}:`, error)
    process.exit(1)
  }
)
