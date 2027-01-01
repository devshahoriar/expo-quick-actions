"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.withAndroidAppIcon = void 0;
const config_plugins_1 = require("@expo/config-plugins");
const image_utils_1 = require("@expo/image-utils");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const { Colors } = config_plugins_1.AndroidConfig;
const dpiValues = {
    mdpi: { folderName: "drawable-mdpi", scale: 1 },
    hdpi: { folderName: "drawable-hdpi", scale: 1.5 },
    xhdpi: { folderName: "drawable-xhdpi", scale: 2 },
    xxhdpi: { folderName: "drawable-xxhdpi", scale: 3 },
    xxxhdpi: { folderName: "drawable-xxxhdpi", scale: 4 },
};
const LEGACY_MIPMAP_FOLDERS = [
    "mipmap-mdpi",
    "mipmap-hdpi",
    "mipmap-xhdpi",
    "mipmap-xxhdpi",
    "mipmap-xxxhdpi",
];
const STALE_MIPMAP_SUFFIXES = [
    "",
    "_round",
    "_foreground",
    "_background",
    "_monochrome",
];
const BASELINE_PIXEL_SIZE = 48;
const ANDROID_RES_PATH = "android/app/src/main/res/";
const MIPMAP_ANYDPI_V26 = "mipmap-anydpi-v26";
const withAndroidAppIcon = (config, props) => {
    const icon = typeof props.src === "string" ? props.src : props.src.foregroundImage;
    if (!icon) {
        return config;
    }
    const name = props.name; // ?? "ic_launcher";
    // NOTE: This is normally `iconBackground`
    const backgroundColorName = `${name}_background_color`;
    const backgroundColor = typeof props.src === "string" ? null : props.src.backgroundColor ?? null;
    const backgroundImage = typeof props.src === "string" ? null : props.src.backgroundImage ?? null;
    const isAdaptive = typeof props.src !== "string";
    // Apply colors.xml changes
    (0, config_plugins_1.withAndroidColors)(config, (config) => {
        if (isAdaptive) {
            config.modResults = Colors.assignColorValue(config.modResults, {
                value: backgroundColor ?? "#FFFFFF",
                name: backgroundColorName,
            });
        }
        else {
            config.modResults = Colors.removeColorItem(backgroundColorName, config.modResults);
        }
        return config;
    });
    return (0, config_plugins_1.withDangerousMod)(config, [
        "android",
        async (config) => {
            await setIconAsync(config.modRequest.projectRoot, {
                icon,
                backgroundColor,
                backgroundImage,
                name,
                baselineSize: BASELINE_PIXEL_SIZE,
            });
            return config;
        },
    ]);
};
exports.withAndroidAppIcon = withAndroidAppIcon;
/**
 * Resizes the user-provided icon to create a single flat composited PNG in each
 * `drawable-*` density folder at a 48dp baseline (48, 72, 96, 144, 192 px),
 * removes stale `mipmap-*` shortcut assets from previous prebuilds, and keeps
 * `@drawable/<name>` protected from R8 resource shrinking.
 */
async function setIconAsync(projectRoot, { icon, backgroundColor, backgroundImage, name, baselineSize, }) {
    if (!icon) {
        return null;
    }
    await configureLegacyIconAsync(projectRoot, icon, backgroundImage, backgroundColor, name, baselineSize);
    await removeStaleIconFiles(projectRoot, name);
    await addToKeepXmlAsync(projectRoot, `@drawable/${name}`, `@mipmap/${name}`);
    return true;
}
/**
 * Generates flat composited shortcut icon PNGs (`drawable-<dpi>/<name>.png`).
 * If an adaptive icon configuration was provided, composites the foreground
 * over `backgroundImage` or `backgroundColor`; otherwise preserves transparency.
 */
async function configureLegacyIconAsync(projectRoot, icon, backgroundImage, backgroundColor, name, baselineSize) {
    return generateMultiLayerImageAsync(projectRoot, {
        icon,
        backgroundImage,
        backgroundColor,
        outputImageFileName: `${name}.png`,
        imageCacheFolder: name + "-android-standard-square",
        backgroundImageCacheFolder: name + "-android-standard-square-background",
        baselineSize,
    });
}
async function removeStaleIconFiles(projectRoot, name) {
    const anyDpiV26Directory = path_1.default.resolve(projectRoot, ANDROID_RES_PATH, MIPMAP_ANYDPI_V26);
    const removals = [
        remove(path_1.default.resolve(anyDpiV26Directory, `${name}.xml`)),
        remove(path_1.default.resolve(anyDpiV26Directory, `${name}_round.xml`)),
    ];
    for (const folder of LEGACY_MIPMAP_FOLDERS) {
        const mipmapDir = path_1.default.resolve(projectRoot, ANDROID_RES_PATH, folder);
        for (const suffix of STALE_MIPMAP_SUFFIXES) {
            removals.push(remove(path_1.default.resolve(mipmapDir, `${name}${suffix}.png`)));
        }
    }
    await Promise.all(removals);
}
async function addToKeepXmlAsync(projectRoot, resourceName, staleResourceName) {
    const rawDirectory = path_1.default.resolve(projectRoot, ANDROID_RES_PATH, "raw");
    await fs_1.default.promises.mkdir(rawDirectory, { recursive: true });
    const keepXmlPath = path_1.default.resolve(rawDirectory, "keep.xml");
    const entries = new Set();
    let existingContent = null;
    if (fs_1.default.existsSync(keepXmlPath)) {
        existingContent = await fs_1.default.promises.readFile(keepXmlPath, "utf8");
        const keepAttrMatch = existingContent.match(/tools:keep\s*=\s*(?:"([^"]*)"|'([^']*)')/);
        const rawList = keepAttrMatch?.[1] ?? keepAttrMatch?.[2] ?? "";
        for (const entry of rawList.split(",")) {
            const trimmed = entry.trim();
            if (trimmed) {
                entries.add(trimmed);
            }
        }
    }
    if (staleResourceName) {
        entries.delete(staleResourceName);
    }
    entries.add(resourceName);
    const keepValue = Array.from(entries).join(",");
    let nextContent;
    if (existingContent && /<resources\b/.test(existingContent)) {
        if (/tools:keep\s*=\s*(?:"[^"]*"|'[^']*')/.test(existingContent)) {
            nextContent = existingContent.replace(/tools:keep\s*=\s*(?:"[^"]*"|'[^']*')/, `tools:keep="${keepValue}"`);
        }
        else {
            const hasToolsNs = /xmlns:tools\s*=/.test(existingContent);
            const inserted = hasToolsNs
                ? `tools:keep="${keepValue}"`
                : `xmlns:tools="http://schemas.android.com/tools"\n    tools:keep="${keepValue}"`;
            nextContent = existingContent.replace(/<resources\b/, `<resources\n    ${inserted}`);
        }
    }
    else {
        nextContent = `<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools"\n    tools:keep="${keepValue}" />\n`;
    }
    await fs_1.default.promises.writeFile(keepXmlPath, nextContent, "utf8");
}
async function generateMultiLayerImageAsync(projectRoot, { icon, backgroundColor, backgroundImage, imageCacheFolder, backgroundImageCacheFolder, borderRadiusRatio, outputImageFileName, backgroundImageFileName, baselineSize, }) {
    await iterateDpiValues(projectRoot, async ({ dpiFolder, scale }) => {
        let iconLayer = await generateIconAsync(projectRoot, {
            baseSize: baselineSize,
            cacheType: imageCacheFolder,
            src: icon,
            scale,
            // backgroundImage overrides backgroundColor
            backgroundColor: backgroundImage
                ? "transparent"
                : backgroundColor ?? "transparent",
            borderRadiusRatio,
        });
        if (backgroundImage) {
            const backgroundLayer = await generateIconAsync(projectRoot, {
                baseSize: baselineSize,
                cacheType: backgroundImageCacheFolder,
                src: backgroundImage,
                scale,
                backgroundColor: "transparent",
                borderRadiusRatio,
            });
            if (backgroundImageFileName) {
                await fs_1.default.promises.writeFile(path_1.default.resolve(dpiFolder, backgroundImageFileName), backgroundLayer);
            }
            else {
                iconLayer = await (0, image_utils_1.compositeImagesAsync)({
                    foreground: iconLayer,
                    background: backgroundLayer,
                });
            }
        }
        else if (backgroundImageFileName) {
            // Remove any instances of ic_launcher_background.png that are there from previous icons
            await deleteIconNamedAsync(projectRoot, backgroundImageFileName);
        }
        await fs_1.default.promises.mkdir(dpiFolder, { recursive: true });
        await fs_1.default.promises.writeFile(path_1.default.resolve(dpiFolder, outputImageFileName), iconLayer);
    });
}
function iterateDpiValues(projectRoot, callback) {
    return Promise.all(Object.values(dpiValues).map((value) => callback({
        dpiFolder: path_1.default.resolve(projectRoot, ANDROID_RES_PATH, value.folderName),
        ...value,
    })));
}
async function deleteIconNamedAsync(projectRoot, name) {
    return iterateDpiValues(projectRoot, ({ dpiFolder }) => {
        return remove(path_1.default.resolve(dpiFolder, name));
    });
}
async function remove(p) {
    if (fs_1.default.existsSync(p)) {
        return fs_1.default.promises.unlink(p);
    }
}
async function generateIconAsync(projectRoot, { cacheType, src, scale, backgroundColor, borderRadiusRatio, baseSize, }) {
    const iconSizePx = baseSize * scale;
    return (await (0, image_utils_1.generateImageAsync)({ projectRoot, cacheType }, {
        src,
        width: iconSizePx,
        height: iconSizePx,
        resizeMode: "cover",
        backgroundColor,
        borderRadius: borderRadiusRatio
            ? iconSizePx * borderRadiusRatio
            : undefined,
    })).source;
}
