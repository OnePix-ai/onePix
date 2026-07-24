export const ffmpegSources = Object.freeze({
  "darwin-x64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg.zip",
        sha256: "a6c41c69e829697e408308f1ecd6acdfd0d0a84973ff3a6bf782beba83885ed6",
        url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffmpeg.zip",
      }),
      Object.freeze({
        name: "ffprobe.zip",
        sha256: "a09b01e8f54ccdbeb661d48952f412edb858860b38ec7fd1c3901a645e3a3b04",
        url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffprobe.zip",
      }),
    ]),
    executables: Object.freeze({
      ffmpeg: "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
      ffprobe: "a947a809f107721a61c643b24e5253e246f946057f4cde51fdbe48af232311d3",
    }),
  }),
  "darwin-arm64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg.zip",
        sha256: "c56f4e2b2ce26a61becf890d8da3415347a1d7d4418cb514915f21612358b790",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffmpeg.zip",
      }),
      Object.freeze({
        name: "ffprobe.zip",
        sha256: "ad74fb26500f9a67864611856a655636d910b47a21c9ee2f2f7bc7cbaa45bbb2",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffprobe.zip",
      }),
    ]),
    executables: Object.freeze({
      ffmpeg: "3b586ff896c0339e8fd574c143aaccac23c80789341e22d4202f8013a133d3a4",
      ffprobe: "67f9128cf2a8c1731a75f63fef1011aeb0222f2562b1402654bcbc6147d58063",
    }),
  }),
  "win32-x64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg-8.0.1-essentials_build.zip",
        redirectOrigins: Object.freeze([
          "https://release-assets.githubusercontent.com",
        ]),
        sha256: "e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673",
        url: "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip",
      }),
    ]),
  }),
  source: Object.freeze({
    signatureSha256: "54ab4020bb4eb280444da74d7aabc282acf6e8500cf6feaefd9821373fa9e72c",
    sha256: "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41",
    signatureUrl: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz.asc",
    url: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz",
  }),
  macBuild: Object.freeze({
    commit: "405af6cf55738b46e02139883d04830f8dd3132b",
    canonicalArchiveSha256: "cef98ded7e58f7d5edbbe4aebdd7f2ba9a03cca6faad0cb41004884ce46a2aee",
    tree: "65bb3efddd96d289dfb2f0870cd511e2522eee95",
    url: "https://git.martin-riedl.de/ffmpeg/build-script",
  }),
});
