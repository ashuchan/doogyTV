import colors, { lightColors, darkColors } from "../colors";

describe("colors constants", () => {
  it("should have correct lightColors theme details", () => {
    expect(lightColors.primary).toBe("#8A5600");
    expect(lightColors.textInverted).toBe("#FFFFFF");
    expect(lightColors.background).toBe("#FFF8F0");
    expect(lightColors.text).toBe("#12131C");
  });

  it("should have correct darkColors softened TV theme values", () => {
    expect(darkColors.primary).toBe("#E0A138"); // Soft Warm Amber-Gold (8.21:1 AAA)
    expect(darkColors.background).toBe("#12131C"); // Deep Midnight Charcoal
    expect(darkColors.card).toBe("#1B1C2A"); // Deeper Slate Panel
    expect(darkColors.accent).toBe("#D96B78"); // Softened Coral
    expect(darkColors.text).toBe("#E6E2DC"); // Warm Soft Off-White (14.33:1 AAA)
    expect(darkColors.textInverted).toBe("#12131C"); // Dark Charcoal on Amber-Gold
    expect(darkColors.error).toBe("#E86E6E"); // Softened Danger Red (6.06:1 on #12131C, 5.53:1 on #1B1C2A)
  });

  it("should export themes under default object", () => {
    expect(colors.light).toBe(lightColors);
    expect(colors.dark).toBe(darkColors);
  });
});
