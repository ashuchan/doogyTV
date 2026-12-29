import colors, { lightColors, darkColors } from "../colors";

describe("colors constants", () => {
  it("should have correct lightColors theme details", () => {
    expect(lightColors.primary).toBe("#8A5600");
    expect(lightColors.textInverted).toBe("#FFFFFF");
    expect(lightColors.background).toBe("#FFF8F0");
    expect(lightColors.text).toBe("#101116");
  });

  it("should have correct darkColors Warm Studio Dark TV theme values", () => {
    expect(darkColors.primary).toBe("#F2B94B"); // Burnished Champagne Gold
    expect(darkColors.background).toBe("#101116"); // Espresso Obsidian
    expect(darkColors.surface).toBe("#1A1C24"); // Tier 2 Surface
    expect(darkColors.card).toBe("#242733"); // Tier 3 Elevated Card
    expect(darkColors.accent).toBe("#E85D75"); // Terracotta Rose
    expect(darkColors.text).toBe("#F3EFEA"); // Warm Alabaster
    expect(darkColors.textInverted).toBe("#101116"); // Espresso Obsidian on Champagne Gold
    expect(darkColors.error).toBe("#F07178"); // Softened Danger Red
  });

  it("should export themes under default object", () => {
    expect(colors.light).toBe(lightColors);
    expect(colors.dark).toBe(darkColors);
  });
});
