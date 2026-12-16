// PHP's own functions (core and the usual bundled extensions) and the language constructs the grammar parses as calls.
// A call of one of these names that the file does not declare, `use function`, or write with a namespace is a call of
// the runtime: 'external'. Lower case, as PHP spells them; the list is deliberately broad (a missing name only turns an
// external call into an unresolved one).
const NAMES = `
abs acos acosh addcslashes addslashes array_change_key_case array_chunk array_column array_combine array_count_values array_diff array_diff_assoc
array_diff_key array_diff_uassoc array_diff_ukey array_fill array_fill_keys array_filter array_flip array_intersect array_intersect_assoc
array_intersect_key array_intersect_uassoc array_intersect_ukey array_is_list array_key_exists array_key_first array_key_last array_keys array_map
array_merge array_merge_recursive array_multisort array_pad array_pop array_product array_push array_rand array_reduce array_replace
array_replace_recursive array_reverse array_search array_shift array_slice array_splice array_sum array_udiff array_udiff_assoc array_udiff_uassoc
array_uintersect array_uintersect_assoc array_uintersect_uassoc array_unique array_unshift array_values array_walk array_walk_recursive arsort asin
asinh asort assert atan atan2 atanh base64_decode base64_encode base_convert basename bin2hex bindec boolval call_user_method ceil chdir checkdate
chmod chop chr chunk_split class_exists class_implements class_parents class_uses clearstatcache closedir compact constant copy cos cosh count
count_chars crc32 crypt ctype_alnum ctype_alpha ctype_cntrl ctype_digit ctype_graph ctype_lower ctype_print ctype_punct ctype_space ctype_upper
ctype_xdigit curl_close curl_exec curl_getinfo curl_init curl_setopt curl_setopt_array current date date_add date_create date_create_immutable
date_default_timezone_get date_default_timezone_set date_diff date_format date_sub debug_backtrace debug_print_backtrace debug_zval_refcount decbin
dechex decoct define defined deg2rad dechex dirname disk_free_space doubleval each end enum_exists error_log error_reporting escapeshellarg
escapeshellcmd exec exp explode expm1 extension_loaded extract fclose feof fflush fgetc fgetcsv fgets file file_exists file_get_contents
file_put_contents fileatime filectime filemtime fileperms filesize filetype filter_input filter_var floatval flock floor flush fmod fnmatch fopen
forward_static_call forward_static_call_array fpassthru fprintf fputcsv fputs fread fscanf fseek fstat ftell ftruncate func_get_arg func_get_args
func_num_args function_exists fwrite gc_collect_cycles gc_disable gc_enable get_called_class get_class get_class_methods get_class_vars
get_debug_type get_object_vars get_parent_class get_resource_type getcwd getenv gettype glob gmdate gmmktime hash hash_algos hash_equals hash_file
hash_final hash_hmac hash_init hash_update header header_remove headers_sent hex2bin hexdec highlight_string hrtime html_entity_decode htmlentities
htmlspecialchars htmlspecialchars_decode http_build_query http_response_code hypot iconv iconv_strlen iconv_substr idate implode in_array ini_get
ini_set intdiv interface_exists intval ip2long is_a is_array is_bool is_callable is_countable is_dir is_double is_executable is_file is_finite
is_float is_infinite is_int is_integer is_iterable is_link is_long is_nan is_null is_numeric is_object is_readable is_resource is_scalar is_string
is_subclass_of is_uploaded_file is_writable is_writeable iterator_apply iterator_count iterator_to_array join json_decode json_encode
json_last_error json_last_error_msg key key_exists krsort ksort lcfirst levenshtein link localeconv localtime log log10 log1p long2ip lstat ltrim
max mb_check_encoding mb_convert_case mb_convert_encoding mb_detect_encoding mb_internal_encoding mb_str_pad mb_str_split mb_strimwidth mb_stripos
mb_strlen mb_strpos mb_strrpos mb_strtolower mb_strtoupper mb_strwidth mb_substr mb_substr_count md5 md5_file memory_get_peak_usage
memory_get_usage metaphone method_exists microtime min mkdir mktime money_format move_uploaded_file mt_getrandmax mt_rand mt_srand natcasesort
natsort next nl2br number_format ob_clean ob_end_clean ob_end_flush ob_flush ob_get_clean ob_get_contents ob_get_flush ob_get_level ob_start octdec
opendir ord output_add_rewrite_var parse_str parse_url password_hash password_needs_rehash password_verify pathinfo pclose php_sapi_name
php_uname phpversion pi popen pos pow preg_filter preg_grep preg_last_error preg_last_error_msg preg_match preg_match_all preg_quote preg_replace
preg_replace_callback preg_replace_callback_array preg_split prev print_r printf property_exists putenv quoted_printable_decode
quoted_printable_encode quotemeta rad2deg rand random_bytes random_int range rawurldecode rawurlencode readdir readfile readlink realpath
register_shutdown_function rename reset restore_error_handler restore_exception_handler rewind rewinddir rmdir round rsort rtrim scandir
serialize session_destroy session_id session_name session_regenerate_id session_start set_error_handler set_exception_handler set_time_limit
setcookie setlocale settype sha1 sha1_file shell_exec shuffle similar_text sin sinh sizeof sleep sort soundex spl_autoload_register
spl_object_hash spl_object_id sprintf sqrt srand sscanf stat str_contains str_ends_with str_getcsv str_ireplace str_pad str_repeat str_replace
str_rot13 str_shuffle str_split str_starts_with str_word_count strcasecmp strchr strcmp strcoll strcspn stream_context_create stream_get_contents
strip_tags stripcslashes stripos stripslashes stristr strlen strnatcasecmp strnatcmp strncasecmp strncmp strpbrk strpos strrchr strrev strripos
strrpos strspn strstr strtok strtolower strtotime strtoupper strtr strval substr substr_compare substr_count substr_replace symlink
sys_get_temp_dir system tan tanh tempnam time timezone_identifiers_list tmpfile touch trait_exists trigger_error trim uasort ucfirst ucwords
uksort umask uniqid unlink unserialize urldecode urlencode usleep usort utf8_decode utf8_encode var_dump var_export version_compare vfprintf vprintf
vsprintf wordwrap array_flip array_find array_any array_all gmp_add bcadd bcsub bcmul bcdiv bcmod bcpow bccomp bcsqrt bcscale ctype_alpha
gettimeofday getmypid gethostname gethostbyname getopt get_include_path set_include_path spl_autoload_unregister spl_autoload_functions
iterator_count array_walk ignore_user_abort connection_status headers_list fdiv is_countable settype lcg_value mt_getrandmax openssl_encrypt
openssl_decrypt openssl_random_pseudo_bytes openssl_sign openssl_verify gzcompress gzuncompress gzencode gzdecode gzdeflate gzinflate zlib_encode
ctype_alnum libxml_use_internal_errors simplexml_load_string simplexml_load_file dom_import_simplexml intl_get_error_code sodium_crypto_secretbox
isset empty die exit eval unset list array
`;

/** The builtin names (lower case). `isset`, `empty`, `die` and `exit` are language constructs the grammar parses as calls. */
export const PHP_BUILTINS: ReadonlySet<string> = new Set(NAMES.split(/\s+/).filter(Boolean));

/** Constructs that look like a call and are none: left out of the call sites. */
export const NOT_CALLS: ReadonlySet<string> = new Set(['isset', 'empty', 'die', 'exit', 'eval', 'unset', 'list', 'array']);

/** Calls that run the function their argument names: the target is dynamic, the call has no callee. */
export const DYNAMIC_CALLS: ReadonlySet<string> = new Set([
  'call_user_func', 'call_user_func_array', 'forward_static_call', 'forward_static_call_array', 'call_user_method',
]);
