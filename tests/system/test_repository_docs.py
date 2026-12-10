"""Keep owned-document validation strict without scanning installed packages."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools import check_repository


class RepositoryDocumentTests(unittest.TestCase):
    def test_installed_and_generated_docs_are_excluded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owned = root / "apps/web/studio"
            owned.mkdir(parents=True)
            (owned / "README.md").write_text("[Owned](guide.md)", encoding="utf-8")
            (owned / "guide.md").write_text("Guide", encoding="utf-8")
            for relative in ("node_modules/example", "dist", "build", ".next"):
                generated = owned / relative
                generated.mkdir(parents=True)
                (generated / "README.md").write_text("[Missing](missing.md)", encoding="utf-8")
            with patch.object(check_repository, "ROOT", root):
                self.assertEqual(check_repository.check_document_links(), 1)

    def test_broken_owned_link_still_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owned = root / "docs"
            owned.mkdir()
            (owned / "README.md").write_text("[Missing](missing.md)", encoding="utf-8")
            with patch.object(check_repository, "ROOT", root):
                with self.assertRaisesRegex(ValueError, "Broken link"):
                    check_repository.check_document_links()


if __name__ == "__main__":
    unittest.main()
