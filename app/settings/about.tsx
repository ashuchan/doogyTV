import React, { useRef, useState } from "react";
import { StyleSheet, View, Text, ScrollView, Linking, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { Image } from "expo-image";
import Constants from "expo-constants";
import { Github, Globe } from "lucide-react-native";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";

export default function AboutScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();
  const appVersion = Constants.expoConfig?.version || "1.0.0";
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const inverted = colors.textInverted || "#12131C";

  const scrollViewRef = useRef<ScrollView>(null);
  const scrollYRef = useRef(0);
  const [linkFocusIdx, setLinkFocusIdx] = useState(0); // 0=GitHub, 1=Website
  const [linkNotice, setLinkNotice] = useState<string | null>(null);

  const handleOpenLink = async (url: string) => {
    try {
      const supported = await Linking.canOpenURL(url);
      if (!supported) {
        setLinkNotice(`No browser available on this device. Visit: ${url}`);
        return;
      }
      setLinkNotice(null);
      await Linking.openURL(url);
    } catch {
      setLinkNotice(`Could not open link on this device. Visit: ${url}`);
    }
  };

  useTVRemoteControl({
    active: isTV && isScreenFocused && focusScopeStackLength === 0,
    onLeft: () => setLinkFocusIdx(0),
    onRight: () => setLinkFocusIdx(1),
    onUp: () => {
      scrollYRef.current = Math.max(0, scrollYRef.current - 160);
      scrollViewRef.current?.scrollTo({ y: scrollYRef.current, animated: true });
    },
    onDown: () => {
      scrollYRef.current += 160;
      scrollViewRef.current?.scrollTo({ y: scrollYRef.current, animated: true });
    },
    onSelect: () => {
      handleOpenLink(
        linkFocusIdx === 0 ? "https://github.com/JehadurRE" : "https://www.jehadurre.me"
      );
    },
    onBack: () => router.back(),
  });

  const renderLinkButton = (idx: number, label: string, url: string, Icon: any) => {
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={linkFocusIdx === idx}
          style={[
            styles.linkButton,
            {
              backgroundColor: colors.primary,
              paddingVertical: 10,
              paddingHorizontal: 16,
            },
          ]}
          focusedStyle={{ borderColor: colors.text }}
          onPress={() => handleOpenLink(url)}
        >
          <Icon size={18} color={inverted} style={styles.linkIcon} />
          <Text style={[styles.linkText, { color: inverted, fontSize: 15 }]}>
            {label}
          </Text>
        </TVFocusable>
      );
    }

    return (
      <Pressable
        style={[
          styles.linkButton,
          {
            backgroundColor: colors.primary,
            paddingVertical: isLarge ? 10 : 6,
            paddingHorizontal: isLarge ? 16 : 12,
          },
        ]}
        onPress={() => handleOpenLink(url)}
      >
        <Icon size={isLarge ? 20 : 16} color={inverted} style={styles.linkIcon} />
        <Text style={[styles.linkText, { color: inverted, fontSize: isLarge ? 16 : 12 }]}>
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <ScrollView
      ref={scrollViewRef}
      onScroll={(e) => {
        scrollYRef.current = e.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={32}
      style={[styles.container, { backgroundColor: colors.background }]}
    >
      <ResponsiveLayout includeSidebarOffset={false}>
        <View style={[styles.header, (isTV || isLarge) && { paddingVertical: getSpacing(24) }]}>
          <Image
            source={require("@/assets/images/icon.png")}
            style={[
              styles.logo,
              (isTV || isLarge) && { width: 104, height: 104, borderRadius: 26 },
            ]}
          />
          <Text style={[styles.appName, { color: colors.text, fontSize: isTV || isLarge ? 30 : 24 }]}>
            doggyTV
          </Text>
          <Text
            style={[styles.version, { color: colors.textSecondary, fontSize: isTV || isLarge ? 16 : 14 }]}
          >
            Version {appVersion}
          </Text>
        </View>

        <View
          style={[
            styles.developerCard,
            {
              backgroundColor: colors.card,
              padding: isTV || isLarge ? getSpacing(20) : 16,
            },
          ]}
        >
          <Image
            source={{ uri: "https://avatars.githubusercontent.com/u/88510650?v=4" }}
            style={[
              styles.developerImage,
              (isTV || isLarge) && { width: 92, height: 92, borderRadius: 46 },
            ]}
          />

          <View style={styles.developerInfo}>
            <Text
              style={[
                styles.developerName,
                { color: colors.text, fontSize: isTV || isLarge ? 22 : 18 },
              ]}
            >
              JehadurRE
            </Text>
            <Text
              style={[
                styles.developerCompany,
                { color: colors.textSecondary, fontSize: isTV || isLarge ? 16 : 14 },
              ]}
            >
              CyArm
            </Text>
            <View style={styles.flagContainer}>
              <Text style={[styles.flag, (isTV || isLarge) && { fontSize: 24 }]}>🇧🇩</Text>
              <Text style={[styles.flag, (isTV || isLarge) && { fontSize: 24 }]}>🇵🇸</Text>
            </View>
            <View style={styles.developerLinks}>
              {renderLinkButton(0, "GitHub", "https://github.com/JehadurRE", Github)}
              {renderLinkButton(1, "Website", "https://www.jehadurre.me", Globe)}
            </View>
            {linkNotice && (
              <Text style={[styles.linkNotice, { color: colors.textSecondary }]}>
                {linkNotice}
              </Text>
            )}
          </View>
        </View>

        <View style={[styles.section, (isTV || isLarge) && { padding: getSpacing(20) }]}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.text, fontSize: isTV || isLarge ? 22 : 18 },
            ]}
          >
            About
          </Text>
          <Text
            style={[
              styles.sectionText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? 16 : 14,
                lineHeight: isTV || isLarge ? 24 : 22,
              },
            ]}
          >
            doggyTV is a modern, user-friendly application for watching IPTV channels on your device.
            It supports standard M3U playlists and provides a seamless viewing experience.
          </Text>
        </View>

        <View style={[styles.section, (isTV || isLarge) && { padding: getSpacing(20) }]}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.text, fontSize: isTV || isLarge ? 22 : 18 },
            ]}
          >
            Features
          </Text>
          <View style={styles.featureList}>
            {[
              "Support for M3U and M3U8 playlists",
              "Categorized channel browsing",
              "Favorites and recently watched",
              "Dark mode support",
              "Automatic playlist updates",
            ].map((feature) => (
              <View key={feature} style={styles.featureItem}>
                <View style={[styles.featureDot, { backgroundColor: colors.primary }]} />
                <Text
                  style={[
                    styles.featureText,
                    {
                      color: colors.textSecondary,
                      fontSize: isTV || isLarge ? 16 : 14,
                      lineHeight: isTV || isLarge ? 24 : 20,
                    },
                  ]}
                >
                  {feature}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <View style={[styles.section, (isTV || isLarge) && { padding: getSpacing(20) }]}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.text, fontSize: isTV || isLarge ? 22 : 18 },
            ]}
          >
            Disclaimer
          </Text>
          <Text
            style={[
              styles.sectionText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? 16 : 14,
                lineHeight: isTV || isLarge ? 24 : 22,
              },
            ]}
          >
            This app does not provide any IPTV content. It is a player for M3U playlists that you provide.
            The developers are not responsible for the content accessed through this application.
            Please ensure you have the right to access any content you stream.
          </Text>
        </View>

        <View style={[styles.section, (isTV || isLarge) && { padding: getSpacing(20) }]}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.text, fontSize: isTV || isLarge ? 22 : 18 },
            ]}
          >
            Privacy
          </Text>
          <Text
            style={[
              styles.sectionText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? 16 : 14,
                lineHeight: isTV || isLarge ? 24 : 22,
              },
            ]}
          >
            doggyTV respects your privacy. We do not collect or store any personal data.
            All your playlists and preferences are stored locally on your device.
          </Text>
        </View>

        <Footer />
      </ResponsiveLayout>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    alignItems: "center",
    padding: 24,
  },
  logo: {
    width: 80,
    height: 80,
    borderRadius: 20,
    marginBottom: 16,
  },
  appName: {
    fontSize: 24,
    fontWeight: "bold",
    marginBottom: 4,
  },
  version: {
    fontSize: 14,
  },
  developerCard: {
    margin: 16,
    borderRadius: 14,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
  },
  developerImage: {
    width: 80,
    height: 80,
    borderRadius: 40,
    marginRight: 16,
  },
  developerInfo: {
    flex: 1,
  },
  developerName: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 4,
  },
  developerCompany: {
    fontSize: 14,
    marginBottom: 8,
  },
  flagContainer: {
    flexDirection: "row",
    marginBottom: 12,
  },
  flag: {
    fontSize: 20,
    marginRight: 8,
  },
  developerLinks: {
    flexDirection: "row",
    gap: 10,
  },
  linkButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  linkIcon: {
    marginRight: 6,
  },
  linkText: {
    fontSize: 14,
    fontWeight: "700",
  },
  linkNotice: {
    fontSize: 14,
    marginTop: 10,
  },
  section: {
    padding: 16,
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 12,
  },
  sectionText: {
    fontSize: 14,
    lineHeight: 22,
  },
  featureList: {
    marginTop: 8,
  },
  featureItem: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  featureDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 8,
  },
  featureText: {
    fontSize: 14,
    lineHeight: 20,
  },
});
