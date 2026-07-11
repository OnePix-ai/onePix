import pytest
from pydantic import ValidationError

from pixelle_video.models.media import MediaResult
from pixelle_video.models.progress import ProgressEvent


@pytest.mark.parametrize("progress", [0.0, 1.0])
def test_progress_accepts_inclusive_bounds(progress: float):
    event = ProgressEvent(event_type="frame_step", progress=progress)

    assert event.progress == progress


@pytest.mark.parametrize("progress", [-0.01, 1.01])
def test_progress_rejects_out_of_range(progress: float):
    with pytest.raises(
        ValueError,
        match=f"Progress must be between 0.0 and 1.0, got {progress}",
    ):
        ProgressEvent(event_type="frame_step", progress=progress)


def test_progress_preserves_optional_fields_without_extra_validation():
    event = ProgressEvent(
        event_type="frame_step",
        progress=0.25,
        frame_current=1,
        frame_total=2,
        step=99,
        action="custom-action",
        extra_info="batch 1/2",
    )

    assert event.frame_current == 1
    assert event.frame_total == 2
    assert event.step == 99
    assert event.action == "custom-action"
    assert event.extra_info == "batch 1/2"


def test_media_result_discriminates_image_and_video_and_preserves_url_strings():
    local_path = "frames/local image/01.png"
    remote_url = "https://fixture.invalid/video.mp4?source=storyboard#segment"
    image = MediaResult(media_type="image", url=local_path)
    video = MediaResult(
        media_type="video",
        url=remote_url,
        duration=1.25,
    )

    assert (image.is_image, image.is_video, image.duration) == (True, False, None)
    assert (video.is_image, video.is_video, video.duration) == (False, True, 1.25)
    assert image.url == local_path
    assert video.url == remote_url


def test_media_result_rejects_unknown_media_type():
    with pytest.raises(ValidationError):
        MediaResult(media_type="audio", url="audio.mp3")
