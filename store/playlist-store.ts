import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Playlist } from "@/types/playlist";
import { fetchM3uPlaylist } from "@/utils/m3u-parser";

export const DEFAULT_DEMO_PLAYLIST: Playlist = {
  id: "default-iptv-org",
  name: "Free Live IPTV Channels",
  url: "https://iptv-org.github.io/iptv/index.m3u",
  lastUpdated: Date.now(),
  channels: [
    {
      id: "demo-1",
      name: "Big Buck Bunny 1080p",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
      category: "Movies & Animation",
      logo: "https://upload.wikimedia.org/wikipedia/commons/c/c5/Big_buck_bunny_poster_big.jpg",
    },
    {
      id: "demo-2",
      name: "Sintel 4K Movie Stream",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
      category: "Movies & Animation",
      logo: "https://upload.wikimedia.org/wikipedia/commons/a/a7/Sintel_poster.jpg",
    },
    {
      id: "demo-3",
      name: "Tears of Steel Sci-Fi Stream",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
      category: "Sci-Fi & Action",
      logo: "https://upload.wikimedia.org/wikipedia/commons/e/ec/Tears_of_Steel_poster.jpg",
    },
    {
      id: "demo-4",
      name: "Elephants Dream HD",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
      category: "Documentary & Tech",
      logo: "https://upload.wikimedia.org/wikipedia/commons/0/0c/Elephants_Dream_poster.jpg",
    },
    {
      id: "demo-5",
      name: "For Bigger Blazes 4K",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4",
      category: "Sports & Action",
      logo: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerBlazes.jpg",
    },
    {
      id: "demo-6",
      name: "NASA TV HD Live",
      url: "https://ntv1.akamaized.net/hls/live/2014075/NASA-NTV1-HLS/master.m3u8",
      category: "Documentary & Tech",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e5/NASA_logo.svg/300px-NASA_logo.svg.png",
    },
    {
      id: "demo-7",
      name: "Red Bull TV Live",
      url: "https://rbmn-live.akamaized.net/hls/live/590964/BoRB-AT/master.m3u8",
      category: "Sports & Action",
      logo: "https://upload.wikimedia.org/wikipedia/en/thumb/f/f5/Red_Bull_GmbH_logo.svg/300px-Red_Bull_GmbH_logo.svg.png",
    },
    {
      id: "demo-8",
      name: "France 24 English Live",
      url: "https://static.france24.com/live/F24_EN_LO_HLS/live_tv.m3u8",
      category: "News & World",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/82/France_24_logo.svg/300px-France_24_logo.svg.png",
    },
    {
      id: "demo-9",
      name: "DW English HD",
      url: "https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8",
      category: "News & World",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/75/Deutsche_Welle_symbol_2012.svg/300px-Deutsche_Welle_symbol_2012.svg.png",
    },
  ],
};

interface PlaylistState {
  playlists: Playlist[];
  loading: boolean;
  error: string | null;
  addPlaylist: (playlist: Playlist) => void;
  removePlaylist: (id: string) => void;
  resetToDefaultPlaylist: () => void;
  fetchPlaylists: (playlistId?: string) => Promise<void>;
}

export const usePlaylistStore = create<PlaylistState>()(
  persist(
    (set, get) => ({
      playlists: [DEFAULT_DEMO_PLAYLIST],
      loading: false,
      error: null,
      
      addPlaylist: (playlist) => {
        set((state) => ({
          playlists: [...state.playlists, playlist],
        }));
      },
      
      removePlaylist: (id) => {
        set((state) => ({
          playlists: state.playlists.filter((playlist) => playlist.id !== id),
        }));
      },

      resetToDefaultPlaylist: () => {
        set({
          playlists: [DEFAULT_DEMO_PLAYLIST],
          error: null,
        });
      },
      
      fetchPlaylists: async (playlistId) => {
        set({ loading: true, error: null });
        
        try {
          const { playlists } = get();
          
          if (playlistId) {
            // Update a specific playlist
            const playlist = playlists.find((p) => p.id === playlistId);
            if (playlist) {
              if (playlist.url.startsWith("local://")) {
                set({ loading: false });
                return;
              }
              const updatedPlaylist = await fetchM3uPlaylist(playlist.url, playlist.name, playlist.id);
              set((state) => ({
                playlists: state.playlists.map((p) =>
                  p.id === playlistId ? updatedPlaylist : p
                ),
                loading: false,
              }));
            } else {
              set({ loading: false });
            }
          } else {
            // Update all playlists
            const updatedPlaylists = await Promise.all(
              playlists.map(async (playlist) => {
                try {
                  if (playlist.url.startsWith("local://")) {
                    return playlist;
                  }
                  return await fetchM3uPlaylist(playlist.url, playlist.name, playlist.id);
                } catch (error) {
                  console.error(`Failed to update playlist ${playlist.id}:`, error);
                  return playlist;
                }
              })
            );
            
            set({ playlists: updatedPlaylists, loading: false });
          }
        } catch (error) {
          console.error("Error fetching playlists:", error);
          set({ 
            error: "Failed to fetch playlists. Please try again later.",
            loading: false 
          });
        }
      },
    }),
    {
      name: "doggytv-playlists",
      storage: createJSONStorage(() => AsyncStorage),
      onRehydrateStorage: () => (state, error) => {
        if (
          error ||
          !state ||
          !state.playlists ||
          !Array.isArray(state.playlists) ||
          state.playlists.length === 0 ||
          (state.playlists.length === 1 && state.playlists[0].url === "local://doggytv-demo-channels") ||
          (state.playlists.length === 1 && (!state.playlists[0].channels || state.playlists[0].channels.length === 0))
        ) {
          if (state) state.playlists = [DEFAULT_DEMO_PLAYLIST];
        }
      },
    }
  )
);