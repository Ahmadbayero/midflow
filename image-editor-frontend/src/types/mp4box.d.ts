declare var MP4Box: MP4Box.MP4BoxStatic;

declare namespace MP4Box {
  interface MP4BoxStatic {
    createFile(): MP4File;
  }

  export interface MP4MediaTrack {
    id: number;
    created: Date;
    modified: Date;
    movie_duration: number;
    movie_timescale: number;
    layer: number;
    alternate_group: number;
    volume: number;
    track_width: number;
    track_height: number;
    timescale: number;
    duration: number;
    bitrate: number;
    codec: string;
    language: string;
    nb_samples: number;
  }

  export interface MP4Info {
    duration: number;
    timescale: number;
    isFragmented: boolean;
    isProgressive: boolean;
    hasIOD: boolean;
    brands: string[];
    created: Date;
    modified: Date;
    tracks: MP4MediaTrack[];
    videoTracks: MP4MediaTrack[];
  }

  export interface MP4Sample {
    number: number;
    track_id: number;
    description_index: number;
    is_rap: boolean;
    timescale: number;
    dts: number;
    cts: number;
    duration: number;
    size: number;
    data: ArrayBuffer;
    is_leading: number;
    is_dependent: number;
    has_redundancy: number;
    degradation_priority: number;
    depends_on: number;
    is_sync: boolean;
  }

  export interface MP4File {
    onReady: (info: MP4Info) => void;
    onError: (e: string) => void;
    onSamples: (track_id: number, ref: any, samples: MP4Sample[]) => void;
    appendBuffer: (data: ArrayBuffer & { fileStart: number }) => number;
    start: () => void;
    stop: () => void;
    flush: () => void;
    setExtractionOptions: (
      track_id: number,
      user?: any,
      options?: { nbSamples?: number; rapAlignment?: number },
    ) => void;
  }
}

