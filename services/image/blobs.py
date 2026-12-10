"""Read private objects and write derivatives without a shared disk in S3 deployments."""
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
import os


class BlobUnavailable(RuntimeError):
    pass


remote = os.getenv("BLOB_BACKEND") == "s3"
bucket = os.getenv("BLOB_BUCKET", "7book")


@lru_cache(maxsize=1)
def client():
    import boto3
    from botocore.config import Config
    return boto3.client("s3", endpoint_url=os.getenv("BLOB_ENDPOINT") or None,
                        region_name=os.getenv("AWS_REGION") or "us-east-1",
                        config=Config(s3={"addressing_style": "path" if os.getenv("BLOB_PATH_STYLE", "1") == "1" else "auto"}))


@contextmanager
def source(key, local):
    if not remote:
        yield local
        return
    from botocore.exceptions import BotoCoreError, ClientError
    with TemporaryDirectory(prefix="seven-photo-") as folder:
        path = Path(folder) / "input"
        try:
            client().download_file(bucket, key, str(path))
        except ClientError as error:
            if (error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 404
                    and os.getenv("BLOB_LEGACY_READ", "1") == "1" and local.is_file()):
                path = local
            else:
                raise BlobUnavailable("Private photo unavailable") from error
        except BotoCoreError as error:
            raise BlobUnavailable("Private photo unavailable") from error
        yield path


def publish(key, path, checksum):
    if not remote:
        return
    from botocore.exceptions import BotoCoreError, ClientError
    try:
        with path.open("rb") as content:
            client().put_object(Bucket=bucket, Key=key, Body=content, ContentLength=path.stat().st_size,
                                ContentType="image/jpeg", Metadata={"sha256": checksum})
    except (BotoCoreError, ClientError) as error:
        raise BlobUnavailable("Private storage is unavailable") from error
    finally:
        path.unlink(missing_ok=True)
