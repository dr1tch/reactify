const fs = require("fs")
const { execSync, execFileSync } = require("child_process")
const { resolve } = require("path")

async function writeJson(filePath, content) {
  await fs.promises.writeFile(
    filePath,
    JSON.stringify(content, null, 2),
    "utf-8"
  )

  return content
}

async function bumpVersion(branchName, packageName, mutatePackageJson = false) {
  console.log("Bumping version...")
  const pkgFile = resolve(`packages/${packageName}`, "package.json")
  let packageJson = JSON.parse(await fs.promises.readFile(pkgFile, "utf-8"))
  const commitHash = execSync("git rev-parse --short HEAD").toString().trim()
  const pkgVersion = branchName.replace(/[^0-9A-Za-z-]/g, "-")
  const versionParts = packageJson.version.split("-")
  const version = versionParts[0]
  const previewVersion = `${version}-${pkgVersion}-${commitHash}`
  packageJson.version =
    branchName === "master" ? getNewVersion(version) : previewVersion

  if (mutatePackageJson) {
    return writeJson(pkgFile, packageJson)
  } else {
    return packageJson
  }
}

function getNewVersion(baseVersion) {
  console.log("📦 getting the latest commit hash...")
  const lastCommitHash = execSync("git rev-parse --short HEAD")
    .toString()
    .trim()
  console.log("Last commit hash: ", lastCommitHash)

  console.log("📦 bumping package version...")
  const newVersion = `${baseVersion}-${lastCommitHash}`
  console.log("new Version: ", newVersion)

  return newVersion
}

function getDistTag(version) {
  // 2.x (Vue 3) publishes under "next" until cutover; "latest" stays 1.x (Vue 2).
  const major = parseInt(version.split(".")[0], 10)

  return major >= 2 ? "next" : "latest"
}

async function updateRootPackageJson(packageJson) {
  const rootPackagePath = resolve("package.json")
  const rootPackageJson = JSON.parse(
    await fs.promises.readFile(rootPackagePath, "utf-8")
  )
  rootPackageJson.dependencies[packageJson.name] = packageJson.version
  await writeJson(rootPackagePath, rootPackageJson)
  await installPkgs(packageJson.name, packageJson.version)

  return ["package.json", "yarn.lock"]
}

async function updateAppPackageJsons(packageJson) {
  const major = packageJson.version.split(".")[0]
  const rootPackageJson = JSON.parse(fs.readFileSync("package.json", "utf-8"))
  const { workspaces } = rootPackageJson
  const files = (workspaces.packages ?? workspaces)
    .map((workspace) => `${workspace}/package.json`)
    .filter((file) => {
      const app = JSON.parse(fs.readFileSync(file, "utf-8"))
      const pinned = app.dependencies?.[packageJson.name]
      if (!pinned?.startsWith(`${major}.`)) {
        return false
      }
      app.dependencies[packageJson.name] = packageJson.version
      fs.writeFileSync(file, JSON.stringify(app, null, 2) + "\n")

      return true
    })

  await waitForPackage(packageJson.name, packageJson.version)
  console.log("📦 Updating yarn.lock...")
  execSync("yarn install --ignore-scripts --ignore-engines", {
    stdio: "inherit",
  })

  return [...files, "yarn.lock"]
}

function commitChanges({ files, packageName, version }) {
  const commands = [
    `git add ${files.join(" ")}`,
    `git commit -m "[Automatic] ${packageName}: release ${version}"`,
  ].join(" && ")
  execSync(commands, { stdio: "inherit" })
}

function pushChanges(branchName) {
  execFileSync("git", ["push", "origin", branchName], { stdio: "inherit" })
}

function buildAndPublishNewVersion(version, packageName) {
  console.log(`📦 Installing dependencies for ${packageName}...`)
  execSync(`cd packages/${packageName} && yarn install --ignore-scripts`, {
    stdio: "inherit",
  })

  console.log(`📦 Building and publishing package version ${version}...`)
  updatePackageJsonVersion(packageName, version)
  const distTag = getDistTag(version)
  console.log(`📦 publishing with dist-tag "${distTag}"...`)
  execSync(
    `cd packages/${packageName} && yarn build && npm publish --access public --tag ${distTag} --registry https://registry.npmjs.org`,
    { stdio: "inherit" }
  )
}

function checkPackageAvailability(packageName, version) {
  try {
    execSync(`npm view ${packageName}@${version}`)
    console.log(`✅ ${packageName}@${version} is available`)

    return true
  } catch (error) {
    console.error(`❌ Error: ${packageName}@${version} is not available`)

    return false
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// npm can take 5+ minutes to serve a new version after publish.
async function waitForPackage(
  name,
  version,
  retryDelay = 10000,
  maxRetries = 90
) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (checkPackageAvailability(name, version)) {
      return
    }
    console.log(
      `Attempt ${attempt}: ${name}@${version} not available. Retrying in ${
        retryDelay / 1000
      } seconds...`
    )
    await sleep(retryDelay)
  }
  throw new Error(`${name}@${version} not on npm after ${maxRetries} attempts`)
}

async function installPkgs(name, version) {
  await waitForPackage(name, version)
  console.log(`📦 Installing ${name}@${version}`)
  execSync(`yarn add -W --ignore-scripts --ignore-engines ${name}@${version}`, {
    stdio: "inherit",
  })
}

const executeCommandSync = (command) => {
  try {
    return execSync(command).toString().trim()
  } catch (error) {
    console.error("Error:", error.message)

    return null
  }
}

function isPackageChanged(packageName) {
  const changedFiles = listChangedFiles()
  console.log({ changedFiles })

  // Anchor on the directory: `packages/ui` must not match `packages/ui-vue3`.
  return changedFiles.some((file) =>
    file.startsWith(`packages/${packageName}/`)
  )
}

function getCurrentBranchName() {
  return execSync("git rev-parse --abbrev-ref HEAD").toString().trim()
}

function listChangedFiles() {
  let baseCommit = ""
  const branchName = getCurrentBranchName()
  let headCommit = ""
  let eventData = {}
  if (branchName === "master" && !!process.env.GITHUB_EVENT_NAME) {
    eventData = JSON.parse(
      fs.readFileSync(process.env.GITHUB_EVENT_PATH || "", "utf8")
    )
    if (eventData.action === "opened") {
      baseCommit = process.env.GITHUB_BASE_REF
      headCommit = process.env.GITHUB_HEAD_REF
    } else if (process.env.GITHUB_EVENT_NAME === "push") {
      baseCommit = "HEAD^" // The previous commit
      headCommit = process.env.GITHUB_SHA // The latest commit SHA
    }
  } else {
    baseCommit = execSync("git rev-parse HEAD^").toString().trim()
    headCommit = execSync("git rev-parse HEAD").toString().trim()
  }

  // Fetch the list of changed files in the merge
  const changedFiles = execSync(
    `git diff --name-only ${baseCommit} ${headCommit ?? ""}`,
    { encoding: "utf-8" }
  )
    .split("\n")
    .filter(Boolean)

  return changedFiles
}

async function build(packageName) {
  console.log(`📦checking for changes in packages/${packageName}...`)
  const isPackageHasChanged = isPackageChanged(packageName)

  if (!isPackageHasChanged) {
    console.log(`✅ No changes in ${packageName}. Skipping package build.`)

    return process.exit(0)
  }

  console.log(`📦 Building ${packageName}...`)

  const command = [
    `cd packages/${packageName}`,
    "yarn install",
    "yarn build",
  ].join(" && ")

  execSync(command, { stdio: "inherit" })

  console.log(`✅ Package ${packageName} built successfully!`)
}

async function publishToNpm(
  packageName,
  mutatePackageJson = false,
  push = true,
  checkForChanges = true
) {
  if (checkForChanges) {
    // 1 - check if there is changes in the api package
    console.log(`📦 checking for changes in packages/${packageName}...`)
    const isPackageHasChanged = isPackageChanged(packageName)

    if (!isPackageHasChanged) {
      console.log(`No changes in ${packageName}. Skipping package build.`)

      return process.exit(0)
    }
  }

  const packageJson = JSON.parse(
    fs.readFileSync(`packages/${packageName}/package.json`, "utf8")
  )
  const oldVersion = packageJson.version
  packageJson.private = false
  fs.writeFileSync(
    `packages/${packageName}/package.json`,
    JSON.stringify(packageJson, null, 2) + "\n"
  )

  const branchName = process.env.GITHUB_HEAD_REF || getCurrentBranchName()
  const updatedPackageJson = await bumpVersion(
    branchName,
    packageName,
    mutatePackageJson
  )
  const newVersion = updatedPackageJson.version
  console.log("version: ", newVersion)

  try {
    buildAndPublishNewVersion(newVersion, packageName)

    if (mutatePackageJson) {
      // 1.x pins the root package.json (Vue 2 apps); 2.x pins each migrated
      // app's own package.json and must not move the root pin.
      let files
      if (getDistTag(newVersion) === "latest") {
        console.log("📦 Updating root package.json...")
        files = [
          ...(await updateRootPackageJson(updatedPackageJson)),
          `packages/${packageName}/package.json`,
        ]
      } else {
        updatePackageJsonVersion(packageName, oldVersion)
        console.log("📦 Updating app package.json pins...")
        files = await updateAppPackageJsons(updatedPackageJson)
      }

      console.log("📦 Committing changes...")
      commitChanges({
        files,
        packageName: packageJson.name,
        version: newVersion,
      })
      if (push) {
        console.log("Pushing changes...")
        pushChanges(branchName)
      }

      console.log("✅ Done!")

      return
    }

    updatePackageJsonVersion(packageName, oldVersion)
    console.log("✅ Package published successfully!")
  } catch (error) {
    console.error(error)
    console.log("❌ Publishing failed, reverting package.json version...")
    updatePackageJsonVersion(packageName, oldVersion)
    process.exit(1)
  }
}

function updatePackageJsonVersion(packageName, version) {
  const pkgFile = resolve(`packages/${packageName}`, "package.json")
  const packageJson = JSON.parse(fs.readFileSync(pkgFile, "utf-8"))
  packageJson.version = version
  fs.writeFileSync(pkgFile, JSON.stringify(packageJson, null, 2), "utf-8")
}

module.exports = {
  buildAndPublishNewVersion,
  isPackageChanged,
  getNewVersion,
  getCurrentBranchName,
  listChangedFiles,
  publishToNpm,
  bumpVersion,
  updateRootPackageJson,
  commitChanges,
  pushChanges,
  installPkgs,
  executeCommandSync,
  build,
}
