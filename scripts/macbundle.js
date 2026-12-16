/*
Builds a self-contained macOS bundle

Usage: node scripts/macbundle.js

Environment variables:
    NODE_VERSION    Node.js version to bundle. Default: 16
    BUNDLE_ARCH     arm64 or x64. Default: arm64
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const spawnSync = require('child_process').spawnSync;

const nodeVersion = (process.env.NODE_VERSION || "16").replace(/^v/, "");
const arch = process.env.BUNDLE_ARCH || "arm64";

const root = path.resolve(__dirname, "..");
const distDir = path.join(root, "dist");
const bundleName = `nodeodx-macos-${arch}`;
const stageDir = path.join(distDir, bundleName);
const outFile = path.join(distDir, `${bundleName}.tar.gz`);

const files = [
    "helpers",
    "libs",
    "public",
    "scripts",
    "tests",
    path.join("docs", "swagger.json"),
    "config-default.json",
    "config.js",
    "index.js",
    "LICENSE",
    "SOURCE",
    "package.json"
];

// Runtime folders
const emptyDirs = ["data", "tmp", path.join("tests", "data")];

const excluded = [
    path.join("scripts", "winbundle.js"),
    path.join("scripts", "macbundle.js")
];

const launcher = `#!/bin/sh
# NodeODX launcher: runs the bundled Node.js runtime from the bundle's folder
SELF="$0"
while [ -L "$SELF" ]; do
    LINK="$(readlink "$SELF")"
    case "$LINK" in
        /*) SELF="$LINK" ;;
        *) SELF="$(dirname "$SELF")/$LINK" ;;
    esac
done
cd "$(dirname "$SELF")" || exit 1
exec ./node index.js "$@"
`;

function run(cmd, args, opts = {}){
    console.log(`> ${cmd} ${args.join(" ")}`);
    const res = spawnSync(cmd, args, Object.assign({ stdio: "inherit" }, opts));
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error(`${cmd} exited with code ${res.status}`);
    return res;
}

function fetchText(url){
    return run("curl", ["-fsSL", "--retry", "3", url], { stdio: ["ignore", "pipe", "inherit"] }).stdout.toString();
}

function sha256(file){
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Downloads the official Node.js release
function addNodeRuntime(){
    const isExact = /^\d+\.\d+\.\d+$/.test(nodeVersion);
    const baseUrl = `https://nodejs.org/dist/${isExact ? "v" + nodeVersion : "latest-v" + nodeVersion + ".x"}`;

    const suffix = `-darwin-${arch}.tar.gz`;
    const entry = fetchText(`${baseUrl}/SHASUMS256.txt`)
                    .split("\n")
                    .map(line => line.trim().split(/\s+/))
                    .find(parts => parts.length === 2 && parts[1].endsWith(suffix));
    if (!entry) throw new Error(`Cannot find a Node.js ${nodeVersion} release for darwin-${arch}`);
    const [checksum, tarball] = entry;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nodeodx-bundle-"));
    try{
        const tarballPath = path.join(tmpDir, tarball);
        run("curl", ["-fsSL", "--retry", "3", "-o", tarballPath, `${baseUrl}/${tarball}`]);

        if (sha256(tarballPath) !== checksum) throw new Error(`Checksum mismatch for ${tarball}`);
        console.log(`Checksum OK for ${tarball}`);

        const prefix = tarball.replace(/\.tar\.gz$/, "");
        run("tar", ["-xzf", tarballPath, "-C", tmpDir, `${prefix}/bin/node`, `${prefix}/LICENSE`]);

        fs.copyFileSync(path.join(tmpDir, prefix, "bin", "node"), path.join(stageDir, "node"));
        fs.chmodSync(path.join(stageDir, "node"), 0o755);
        fs.copyFileSync(path.join(tmpDir, prefix, "LICENSE"), path.join(stageDir, "LICENSE.node"));
    }finally{
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function verifySignature(){
    if (os.platform() !== "darwin"){
        console.log("Not running on macOS, skipping signature checks");
        return;
    }

    const nodeBin = path.join(stageDir, "node");
    run("codesign", ["--verify", "--strict", "--verbose=2", nodeBin]);
    run("codesign", ["--verify", "-R=notarized", "--check-notarization", "--verbose=2", nodeBin]);
}

try{
    console.log(`Building ${bundleName} (Node.js ${nodeVersion})`);

    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.rmSync(outFile, { force: true });
    fs.mkdirSync(stageDir, { recursive: true });

    for (let file of files){
        console.log(`Adding ${file}`);
        fs.cpSync(path.join(root, file), path.join(stageDir, file), {
            recursive: true,
            filter: src => {
                const rel = path.relative(root, src);
                if (path.basename(src) === ".DS_Store") return false;
                if (excluded.indexOf(rel) !== -1) return false;

                // Skip the content of runtime folders
                return !emptyDirs.some(dir => rel.startsWith(dir + path.sep));
            }
        });
    }

    for (let dir of emptyDirs){
        fs.mkdirSync(path.join(stageDir, dir), { recursive: true });
    }

    console.log("Installing dependencies");
    run("npm", ["install", "--omit=dev", "--no-package-lock", "--no-audit", "--no-fund"], { cwd: stageDir });

    const addons = run("find", ["node_modules", "-name", "*.node"], { cwd: stageDir, stdio: ["ignore", "pipe", "inherit"] }).stdout.toString().trim();
    if (addons) throw new Error(`Native addons found, these would need to be signed:\n${addons}`);

    addNodeRuntime();
    verifySignature();

    fs.writeFileSync(path.join(stageDir, "nodeodx"), launcher, { mode: 0o755 });

    run("tar", ["-czf", outFile, "-C", distDir, bundleName], {
        env: Object.assign({}, process.env, { COPYFILE_DISABLE: "1" })
    });

    console.log(`Bundle ==> ${path.relative(root, outFile)}`);
}catch(e){
    console.error(`Bundle failed: ${e.message}`);
    process.exit(1);
}
