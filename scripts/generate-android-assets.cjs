const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

const root = path.resolve(__dirname, "..");
const resources = path.join(root, "android", "app", "src", "main", "res");
const logoPath = path.join(root, "public", "Locatelly-logo.png");
const backgroundColor = "#2587B8";

async function main() {
  const logo = sharp(logoPath);
  const densities = {
    ldpi: 36,
    mdpi: 48,
    hdpi: 72,
    xhdpi: 96,
    xxhdpi: 144,
    xxxhdpi: 192,
  };

  for (const [density, size] of Object.entries(densities)) {
    const directory = path.join(resources, `mipmap-${density}`);
    for (const name of ["ic_launcher.png", "ic_launcher_round.png"]) {
      await logo.clone().resize(size, size).png().toFile(path.join(directory, name));
    }
    const adaptiveSize = Math.round(size * 2.25);
    await logo.clone().resize(adaptiveSize, adaptiveSize).png()
      .toFile(path.join(directory, "ic_launcher_background.png"));
    await sharp({
      create: {
        width: adaptiveSize,
        height: adaptiveSize,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    }).png().toFile(path.join(directory, "ic_launcher_foreground.png"));
  }

  for (const iconPath of [path.join(root, "public", "Locatelly-192.png"), path.join(root, "public", "Locatelly-512.png")]) {
    const size = path.basename(iconPath).includes("192") ? 192 : 512;
    await logo.clone().resize(size, size).png().toFile(iconPath);
  }

  for (const entry of await fs.readdir(resources, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("drawable")) continue;
    const directory = path.join(resources, entry.name);
    if (!(await fs.readdir(directory)).includes("splash.png")) continue;
    const splashPath = path.join(resources, entry.name, "splash.png");
    const { width, height } = await sharp(splashPath).metadata();
    if (!width || !height) throw new Error(`Invalid splash dimensions: ${splashPath}`);
    const markSize = Math.round(Math.min(width, height) * 0.5);
    const mark = await logo.clone().resize(markSize, markSize).png().toBuffer();
    await sharp({
      create: {
        width,
        height,
        channels: 4,
        background: backgroundColor,
      },
    })
      .composite([{ input: mark, gravity: "centre" }])
      .png()
      .toFile(splashPath);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
