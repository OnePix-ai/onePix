export interface LegacyTemplateInventoryRecord {
  readonly path: string;
  readonly sha256: string;
}

function record(path: string, sha256: string): LegacyTemplateInventoryRecord {
  return Object.freeze({ path, sha256 });
}

export const legacyTemplateInventory: readonly LegacyTemplateInventoryRecord[] = Object.freeze([
  record("templates/1080x1080/image_minimal_framed.html", "762d8209b41fc363794addc7dc4aef543ae943e6529d988c07e88d001fbd03eb"),
  record("templates/1080x1920/asset_default.html", "e974a90f5e756427f4a04037320bf48e88afc265653a83a7aed34d265d4dc112"),
  record("templates/1080x1920/image_blur_card.html", "6c95bcb71cb435f9181c0a2d40af04b78e32799c62249f203ffe704204004efe"),
  record("templates/1080x1920/image_book.html", "d470c3433b93081e720f854de011cc1ce0a88e0a61b004aa68881e3d03430dc4"),
  record("templates/1080x1920/image_cartoon.html", "944f47af3ddad27f2f9dc3ac8e1fb45813a3249d0d0d9504eae94f8df13cf9be"),
  record("templates/1080x1920/image_default.html", "d910c098c17eed7b4b304f5a40ad2fe8201ed30004a9d16658153aecb1f74e4e"),
  record("templates/1080x1920/image_elegant.html", "1e2011c1b880818d524985b1866288a1de5f76b1c057eed23456c3ff4c7b85ee"),
  record("templates/1080x1920/image_excerpt.html", "f24b929bd954fd09645662c95b354d6af15cff9ad528b3be757a702ebd8c7397"),
  record("templates/1080x1920/image_fashion_vintage.html", "cfd835abf5ae79d0b6a8ec57a390b0868903303f269d3b2f73de0f27ca5e33b1"),
  record("templates/1080x1920/image_full.html", "03a32b2f8ac95ab6f24ce182dadb717e6c6c58262f4ad5459c6a08ea6a118c38"),
  record("templates/1080x1920/image_healing.html", "19a91c5e24a86aa0fdf4158c7cfaa8dd8b80539534a65fcbbe24a573555abbc6"),
  record("templates/1080x1920/image_health_preservation.html", "cb8194bc7be48adf45bf2b6299530bf56e52b8110f80833b5102d2e503b4c1e7"),
  record("templates/1080x1920/image_life_insights.html", "1fab1bd2a6dc5b51ca7453b599c00fc34858e8be0a6cc8ec3d86e50519766e6d"),
  record("templates/1080x1920/image_life_insights_light.html", "a96f2e07cd8968519cd02ddac1ea666483aa43d67a713d1a2d4fd2aab1d7bbdf"),
  record("templates/1080x1920/image_long_text.html", "2c2cc2090507bfafa3047c123c967a5f57db8ab37cc073af86f4461e0debd0da"),
  record("templates/1080x1920/image_modern.html", "fe6e261d3fbe9b4ebf848e013991a836b17c922e588e0a327ddfbf08a2c71734"),
  record("templates/1080x1920/image_neon.html", "ec75eb57b0810a62eb7eed66c9901b941271e312a1f0617f0b09c94360de0351"),
  record("templates/1080x1920/image_psychology_card.html", "8339cc4a5459f9f2594bdbf26dd03171bb0a80da7917cccd6b94b9a0d51c4962"),
  record("templates/1080x1920/image_purple.html", "f1435d03e6a882a12ff1023f5b8c003fb24e1e23408977ad72e498f6f645129b"),
  record("templates/1080x1920/image_satirical_cartoon.html", "1fe0eae0c0e12feba0ec40a4668b93ac9b431f3dbdbd1f4b2ddd7be8048167bb"),
  record("templates/1080x1920/image_simple_black.html", "8e208dfdba73805bf490a46ad9dd5e7cc3f08bd988d1187e63b730af35cee877"),
  record("templates/1080x1920/image_simple_line_drawing.html", "aad7bdbe6452490ee9fec38ca5ce1d191b2f32da1b840bfc1c5011c8848ec441"),
  record("templates/1080x1920/static_default.html", "a073df254b565356f24cf162c26eb9527c368b09610b1c17638e7a0e846d1db1"),
  record("templates/1080x1920/static_excerpt.html", "87b09c49414d7597d88d60e0debb0c16c98712cb41748821cc4692923adc5c9d"),
  record("templates/1080x1920/video_default.html", "f374516dfd39cc4313ff70072c2e3fb2c719815dc4b369938ccf4eb9a3e56159"),
  record("templates/1080x1920/video_healing.html", "ba8e17467deb8c0bfbd1542b2aebeb82b245af540bce21b21cc1fadd3166f640"),
  record("templates/1920x1080/image_book.html", "2d2fc3cfa9729ff084279f530bda19a94cb748fc106ced2c94c80e356bfe1136"),
  record("templates/1920x1080/image_film.html", "ea15b78c48841bb001437a5d31b96a3414381fae6ea0a13577c410d45f86e702"),
  record("templates/1920x1080/image_full.html", "6fda67d0ab1307cfae8d3e4efe789d561e6ce3fdd5abf107b5ae574651b02f6b"),
  record("templates/1920x1080/image_ultrawide_minimal.html", "b51d4769dd1eb72ba1fd72618ecdeb5dfb2d21b03ed09ac6fb4aad3e3c3bef30"),
  record("templates/1920x1080/image_wide_darktech.html", "64a6613d006239a123ef4f52a3e155586b2fe25f2fb33323473d06a01b6a0daa"),
]);
