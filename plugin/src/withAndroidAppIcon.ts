import {
  AndroidConfig,
  ConfigPlugin,
  withAndroidColors,
  withDangerousMod,
} from "@expo/config-plugins";
import { compositeImagesAsync, generateImageAsync } from "@expo/image-utils";
import fs from "fs";
import path from "path";

const { Colors } = AndroidConfig;

type DPIString = "mdpi" | "hdpi" | "xhdpi" | "xxhdpi" | "xxxhdpi";
type dpiMap = Record<DPIString, { folderName: string; scale: number }>;

const dpiValues: dpiMap = {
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

export type AdaptiveIcon = {
  foregroundImage: string;
  backgroundColor?: string;
  backgroundImage?: string;
  monochromeImage?: string;
};

export type AndroidImageProps = {
  name: string;
  src: string | AdaptiveIcon;
};

export const withAndroidAppIcon: ConfigPlugin<AndroidImageProps> = (
  config,
  props
) => {
  const icon =
    typeof props.src === "string" ? props.src : props.src.foregroundImage;

  if (!icon) {
    return config;
  }

  const name = props.name; // ?? "ic_launcher";
  // NOTE: This is normally `iconBackground`
  const backgroundColorName = `${name}_background_color`;
  const backgroundColor =
    typeof props.src === "string" ? null : props.src.backgroundColor ?? null;
  const backgroundImage =
    typeof props.src === "string" ? null : props.src.backgroundImage ?? null;

  const isAdaptive = typeof props.src !== "string";
  // Apply colors.xml changes
  withAndroidColors(config, (config) => {
    if (isAdaptive) {
      config.modResults = Colors.assignColorValue(config.modResults, {
        value: backgroundColor ?? "#FFFFFF",
        name: backgroundColorName,
      });
    } else {
      config.modResults = Colors.removeColorItem(
        backgroundColorName,
        config.modResults
      );
    }

    return config;
  });

  return withDangerousMod(config, [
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

/**
 * Resizes the user-provided icon to create a single flat composited PNG in each
 * `drawable-*` density folder at a 48dp baseline (48, 72, 96, 144, 192 px),
 * removes stale `mipmap-*` shortcut assets from previous prebuilds, and keeps
 * `@drawable/<name>` protected from R8 resource shrinking.
 */
async function setIconAsync(
  projectRoot: string,
  {
    icon,
    backgroundColor,
    backgroundImage,
    name,
    baselineSize,
  }: {
    icon: string | null;
    backgroundColor: string | null;
    backgroundImage: string | null;
    name: string;
    baselineSize: number;
  }
) {
  if (!icon) {
    return null;
  }

  await configureLegacyIconAsync(
    projectRoot,
    icon,
    backgroundImage,
    backgroundColor,
    name,
    baselineSize
  );
  await removeStaleIconFiles(projectRoot, name);
  await addToKeepXmlAsync(projectRoot, `@drawable/${name}`, `@mipmap/${name}`);

  return true;
}

/**
 * Generates flat composited shortcut icon PNGs (`drawable-<dpi>/<name>.png`).
 * If an adaptive icon configuration was provided, composites the foreground
 * over `backgroundImage` or `backgroundColor`; otherwise preserves transparency.
 */
async function configureLegacyIconAsync(
  projectRoot: string,
  icon: string,
  backgroundImage: string | null,
  backgroundColor: string | null,
  name: string,
  baselineSize: number
) {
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

async function removeStaleIconFiles(projectRoot: string, name: string) {
  const anyDpiV26Directory = path.resolve(
    projectRoot,
    ANDROID_RES_PATH,
    MIPMAP_ANYDPI_V26
  );
  const removals: Promise<void>[] = [
    remove(path.resolve(anyDpiV26Directory, `${name}.xml`)),
    remove(path.resolve(anyDpiV26Directory, `${name}_round.xml`)),
  ];

  for (const folder of LEGACY_MIPMAP_FOLDERS) {
    const mipmapDir = path.resolve(projectRoot, ANDROID_RES_PATH, folder);
    for (const suffix of STALE_MIPMAP_SUFFIXES) {
      removals.push(remove(path.resolve(mipmapDir, `${name}${suffix}.png`)));
    }
  }

  await Promise.all(removals);
}

async function addToKeepXmlAsync(
  projectRoot: string,
  resourceName: string,
  staleResourceName?: string
) {
  const rawDirectory = path.resolve(projectRoot, ANDROID_RES_PATH, "raw");
  await fs.promises.mkdir(rawDirectory, { recursive: true });
  const keepXmlPath = path.resolve(rawDirectory, "keep.xml");

  const entries = new Set<string>();
  let existingContent: string | null = null;

  if (fs.existsSync(keepXmlPath)) {
    existingContent = await fs.promises.readFile(keepXmlPath, "utf8");
    const keepAttrMatch = existingContent.match(
      /tools:keep\s*=\s*(?:"([^"]*)"|'([^']*)')/
    );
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

  let nextContent: string;
  if (existingContent && /<resources\b/.test(existingContent)) {
    if (/tools:keep\s*=\s*(?:"[^"]*"|'[^']*')/.test(existingContent)) {
      nextContent = existingContent.replace(
        /tools:keep\s*=\s*(?:"[^"]*"|'[^']*')/,
        `tools:keep="${keepValue}"`
      );
    } else {
      const hasToolsNs = /xmlns:tools\s*=/.test(existingContent);
      const inserted = hasToolsNs
        ? `tools:keep="${keepValue}"`
        : `xmlns:tools="http://schemas.android.com/tools"\n    tools:keep="${keepValue}"`;
      nextContent = existingContent.replace(
        /<resources\b/,
        `<resources\n    ${inserted}`
      );
    }
  } else {
    nextContent = `<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools"\n    tools:keep="${keepValue}" />\n`;
  }

  await fs.promises.writeFile(keepXmlPath, nextContent, "utf8");
}

async function generateMultiLayerImageAsync(
  projectRoot: string,
  {
    icon,
    backgroundColor,
    backgroundImage,
    imageCacheFolder,
    backgroundImageCacheFolder,
    borderRadiusRatio,
    outputImageFileName,
    backgroundImageFileName,
    baselineSize,
  }: {
    icon: string;
    backgroundImage: string | null;
    backgroundColor: string | null;
    imageCacheFolder: string;
    backgroundImageCacheFolder: string;
    backgroundImageFileName?: string;
    borderRadiusRatio?: number;
    outputImageFileName: string;
    baselineSize: number;
  }
) {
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
        await fs.promises.writeFile(
          path.resolve(dpiFolder, backgroundImageFileName),
          backgroundLayer
        );
      } else {
        iconLayer = await compositeImagesAsync({
          foreground: iconLayer,
          background: backgroundLayer,
        });
      }
    } else if (backgroundImageFileName) {
      // Remove any instances of ic_launcher_background.png that are there from previous icons
      await deleteIconNamedAsync(projectRoot, backgroundImageFileName);
    }

    await fs.promises.mkdir(dpiFolder, { recursive: true });
    await fs.promises.writeFile(
      path.resolve(dpiFolder, outputImageFileName),
      iconLayer
    );
  });
}

function iterateDpiValues(
  projectRoot: string,
  callback: (value: {
    dpiFolder: string;
    folderName: string;
    scale: number;
  }) => Promise<void>
) {
  return Promise.all(
    Object.values(dpiValues).map((value) =>
      callback({
        dpiFolder: path.resolve(
          projectRoot,
          ANDROID_RES_PATH,
          value.folderName
        ),
        ...value,
      })
    )
  );
}

async function deleteIconNamedAsync(projectRoot: string, name: string) {
  return iterateDpiValues(projectRoot, ({ dpiFolder }) => {
    return remove(path.resolve(dpiFolder, name));
  });
}

async function remove(p: string) {
  if (fs.existsSync(p)) {
    return fs.promises.unlink(p);
  }
}

async function generateIconAsync(
  projectRoot: string,
  {
    cacheType,
    src,
    scale,
    backgroundColor,
    borderRadiusRatio,
    baseSize,
  }: {
    cacheType: string;
    src: string;
    scale: number;
    backgroundColor: string;
    borderRadiusRatio?: number;
    baseSize: number;
  }
) {
  const iconSizePx = baseSize * scale;

  return (
    await generateImageAsync(
      { projectRoot, cacheType },
      {
        src,
        width: iconSizePx,
        height: iconSizePx,
        resizeMode: "cover",
        backgroundColor,
        borderRadius: borderRadiusRatio
          ? iconSizePx * borderRadiusRatio
          : undefined,
      }
    )
  ).source;
}
