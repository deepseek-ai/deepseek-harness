-- Read the identity of the store and the extraction settings the index describes.
SELECT source_tag, options_key FROM search_meta WHERE singleton = 1;
