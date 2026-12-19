<?php
/**
 * The plugin's one option: what the settings page saves, and how a submitted
 * form is cleaned before it is.
 *
 * @package Tellfix
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Reads and sanitises the `tellfix_settings` option.
 */
final class Tellfix_Settings {

	/** The option every setting lives in. */
	const OPTION = 'tellfix_settings';

	/** A project key as the dashboard shows it. */
	const KEY_PATTERN = '/^pk_[A-Za-z0-9_-]+$/';

	/** Where the widget's script is served. */
	const SCRIPT_URL = 'https://app.tellfix.app/widget.js';

	/** Where reports are sent. */
	const ENDPOINT = 'https://app.tellfix.app/ingest';

	/** The dashboard, where the project key and the project's domains are. */
	const DASHBOARD_URL = 'https://app.tellfix.app/';

	const POSITIONS = array( 'bottom-right', 'bottom-left', 'top-right', 'top-left' );
	const THEMES    = array( 'dark', 'light', 'system' );
	const BUTTONS   = array( 'floating', 'own' );
	const AUDIENCES = array( 'everyone', 'logged_in', 'roles' );

	/**
	 * What a site has before the settings page is first saved. Nothing loads
	 * until a project key is set, and the signed-in user is not sent unless
	 * the admin turns that on.
	 *
	 * @return array<string, mixed>
	 */
	public static function defaults() {
		return array(
			'project_key'      => '',
			'position'         => 'bottom-right',
			'theme'            => 'dark',
			'button'           => 'floating',
			'mount'            => '',
			'feature_requests' => true,
			'identify'         => false,
			'audience'         => 'everyone',
			'roles'            => array(),
			'front_end'        => true,
			'admin_area'       => false,
			'exclude'          => array(),
		);
	}

	/**
	 * The saved settings, with a default for anything missing.
	 *
	 * @return array<string, mixed>
	 */
	public static function get() {
		$saved = get_option( self::OPTION, array() );
		if ( ! is_array( $saved ) ) {
			$saved = array();
		}
		return array_merge( self::defaults(), array_intersect_key( $saved, self::defaults() ) );
	}

	/**
	 * Whether a project key that could be real is saved. Until there is one,
	 * the plugin prints nothing and so contacts no server.
	 *
	 * @param array<string, mixed> $settings From get().
	 * @return bool
	 */
	public static function has_key( $settings ) {
		return is_string( $settings['project_key'] ) && 1 === preg_match( self::KEY_PATTERN, $settings['project_key'] );
	}

	/**
	 * Cleans a submitted settings form into what is stored. Every value is
	 * checked against what it may be; anything else falls back to the
	 * saved value (the key) or the default. It may run on its own output
	 * (WordPress calls it twice when the option is first added), so it
	 * accepts what it returns.
	 *
	 * @param mixed $input The submitted form.
	 * @return array<string, mixed>
	 */
	public static function sanitize( $input ) {
		// options.php has already unslashed the form.
		$input    = is_array( $input ) ? $input : array();
		$defaults = self::defaults();
		$current  = self::get();
		$clean    = array();

		$key = isset( $input['project_key'] ) && is_string( $input['project_key'] ) ? trim( $input['project_key'] ) : '';
		if ( '' === $key || 1 === preg_match( self::KEY_PATTERN, $key ) ) {
			$clean['project_key'] = $key;
		} else {
			$clean['project_key'] = $current['project_key'];
			add_settings_error(
				self::OPTION,
				'tellfix_project_key',
				__( 'That is not a project key. Copy it from your project\'s Settings in the Tellfix dashboard: it starts with pk_.', 'tellfix' )
			);
		}

		$clean['position'] = self::choice( $input, 'position', self::POSITIONS, $defaults['position'] );
		$clean['theme']    = self::choice( $input, 'theme', self::THEMES, $defaults['theme'] );
		$clean['button']   = self::choice( $input, 'button', self::BUTTONS, $defaults['button'] );
		$clean['audience'] = self::choice( $input, 'audience', self::AUDIENCES, $defaults['audience'] );

		$clean['mount'] = isset( $input['mount'] ) && is_string( $input['mount'] ) ? sanitize_text_field( $input['mount'] ) : '';

		foreach ( array( 'feature_requests', 'identify', 'front_end', 'admin_area' ) as $flag ) {
			$clean[ $flag ] = ! empty( $input[ $flag ] );
		}

		$known          = array_keys( wp_roles()->get_names() );
		$roles          = isset( $input['roles'] ) && is_array( $input['roles'] ) ? array_map( 'strval', $input['roles'] ) : array();
		$clean['roles'] = array_values( array_intersect( $roles, $known ) );

		$clean['exclude'] = self::exclusions( isset( $input['exclude'] ) ? $input['exclude'] : array() );

		return $clean;
	}

	/**
	 * One of a fixed set of values, or the default.
	 *
	 * @param array<string, mixed> $input   The submitted form.
	 * @param string               $name    The field.
	 * @param string[]             $allowed What it may be.
	 * @param string               $fallback Its default.
	 * @return string
	 */
	private static function choice( $input, $name, $allowed, $fallback ) {
		return isset( $input[ $name ] ) && in_array( $input[ $name ], $allowed, true ) ? $input[ $name ] : $fallback;
	}

	/**
	 * The "never load on" list: one entry a line, each a post ID or a path
	 * that starts with "/" (a trailing "*" matches everything under it).
	 * Anything else is dropped. Paths keep no query string or fragment, and
	 * are stored decoded, as a reader types them ("/über", not "/%C3%BCber").
	 *
	 * @param string|string[] $value The textarea, or the stored list.
	 * @return string[]
	 */
	public static function exclusions( $value ) {
		$lines = is_array( $value ) ? $value : preg_split( '/\r\n|\r|\n/', (string) $value );
		$clean = array();
		foreach ( $lines as $line ) {
			$line = trim( (string) $line );
			if ( preg_match( '/^\d+$/', $line ) ) {
				$id = (string) absint( $line );
				if ( '0' !== $id ) {
					$clean[] = $id;
				}
			} elseif ( '' !== $line && '/' === $line[0] ) {
				$path = sanitize_text_field( rawurldecode( preg_replace( '/[?#].*$/', '', $line ) ) );
				if ( '' !== $path && '/' === $path[0] ) {
					$clean[] = $path;
				}
			}
		}
		return array_values( array_unique( $clean ) );
	}
}
