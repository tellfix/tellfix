<?php
/**
 * What the plugin prints: the widget's script tag, and the line that says who
 * is signed in, at the foot of the pages the settings allow.
 *
 * @package Tellfix
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Prints the tag in wp_footer (the site) and admin_footer (wp-admin).
 */
final class Tellfix_Output {

	/**
	 * Hooks the printing in.
	 *
	 * @return void
	 */
	public static function register() {
		add_action( 'wp_footer', array( __CLASS__, 'print_front_end' ) );
		add_action( 'admin_footer', array( __CLASS__, 'print_admin_area' ) );
	}

	/**
	 * At the foot of a page of the site.
	 *
	 * @return void
	 */
	public static function print_front_end() {
		self::print_for( 'front_end' );
	}

	/**
	 * At the foot of a wp-admin screen.
	 *
	 * @return void
	 */
	public static function print_admin_area() {
		self::print_for( 'admin_area' );
	}

	/**
	 * Prints the tag, and the identify line after it, when this page should
	 * have the widget.
	 *
	 * @param string $context "front_end" or "admin_area".
	 * @return void
	 */
	public static function print_for( $context ) {
		$settings = Tellfix_Settings::get();
		if ( ! self::should_load( $settings, $context ) ) {
			return;
		}

		// wp_print_script_tag() escapes every attribute.
		wp_print_script_tag( self::attributes( $settings ) );

		$identity = self::identity( $settings );
		if ( null !== $identity ) {
			wp_print_inline_script_tag( self::identify_script( $identity ) );
		}
	}

	/**
	 * The script tag's attributes, one for each setting. The names are the
	 * ones the widget reads off its tag (widget/src/lib/config.ts in the
	 * Tellfix repository; a test there holds this list to it).
	 *
	 * @param array<string, mixed> $settings From Tellfix_Settings::get().
	 * @return array<string, string>
	 */
	public static function attributes( $settings ) {
		$attributes = array(
			'src'                   => Tellfix_Settings::SCRIPT_URL,
			'data-project'          => $settings['project_key'],
			'data-endpoint'         => Tellfix_Settings::ENDPOINT,
			'data-position'         => $settings['position'],
			'data-theme'            => $settings['theme'],
			'data-feature-requests' => $settings['feature_requests'] ? 'on' : 'off',
		);
		if ( 'own' === $settings['button'] ) {
			// No floating button: the widget opens from the site's own element.
			$attributes['data-mode'] = 'mount';
			if ( '' !== $settings['mount'] ) {
				$attributes['data-mount'] = $settings['mount'];
			}
		}

		/**
		 * Filters the widget's script tag attributes, for example to add a
		 * `data-*` setting the settings page has no field for.
		 *
		 * @param array<string, string> $attributes Attribute names and values.
		 * @param array<string, mixed>  $settings   The plugin's settings.
		 */
		return apply_filters( 'tellfix_script_attributes', $attributes, $settings );
	}

	/**
	 * Whether this page gets the widget: a key is saved, this part of the
	 * site is on, the visitor is in the chosen audience, and the page is not
	 * on the exclude list.
	 *
	 * @param array<string, mixed> $settings From Tellfix_Settings::get().
	 * @param string               $context  "front_end" or "admin_area".
	 * @return bool
	 */
	public static function should_load( $settings, $context ) {
		$load = Tellfix_Settings::has_key( $settings )
			&& in_array( $context, array( 'front_end', 'admin_area' ), true )
			&& ! empty( $settings[ $context ] )
			&& self::in_audience( $settings )
			&& ( 'admin_area' === $context || ! self::is_excluded( $settings['exclude'] ) );

		/**
		 * Filters whether the widget loads on this page. A key must still be
		 * saved: nothing is printed without one.
		 *
		 * @param bool                 $load     Whether the settings allow it here.
		 * @param string               $context  "front_end" or "admin_area".
		 * @param array<string, mixed> $settings The plugin's settings.
		 */
		return Tellfix_Settings::has_key( $settings ) && (bool) apply_filters( 'tellfix_should_load', $load, $context, $settings );
	}

	/**
	 * Whether the visitor is someone the widget is shown to.
	 *
	 * @param array<string, mixed> $settings From Tellfix_Settings::get().
	 * @return bool
	 */
	private static function in_audience( $settings ) {
		if ( 'everyone' === $settings['audience'] ) {
			return true;
		}
		if ( ! is_user_logged_in() ) {
			return false;
		}
		if ( 'logged_in' === $settings['audience'] ) {
			return true;
		}
		$user = wp_get_current_user();
		return array() !== array_intersect( (array) $user->roles, (array) $settings['roles'] );
	}

	/**
	 * Whether the page is on the exclude list, by its post ID or its path.
	 *
	 * @param string[] $exclude From Tellfix_Settings::exclusions().
	 * @return bool
	 */
	private static function is_excluded( $exclude ) {
		if ( empty( $exclude ) ) {
			return false;
		}

		$id = ( is_singular() || is_home() ) ? (string) get_queried_object_id() : '0';
		if ( '0' !== $id && in_array( $id, $exclude, true ) ) {
			return true;
		}

		$path = self::request_path();
		foreach ( $exclude as $entry ) {
			if ( '/' !== substr( (string) $entry, 0, 1 ) ) {
				continue;
			}
			if ( '*' === substr( $entry, -1 ) ) {
				if ( 0 === strpos( $path, substr( $entry, 0, -1 ) ) ) {
					return true;
				}
			} elseif ( untrailingslashit( $entry ) === untrailingslashit( $path ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The path of this request, decoded, without the query string.
	 *
	 * @return string
	 */
	private static function request_path() {
		$uri  = isset( $_SERVER['REQUEST_URI'] ) ? esc_url_raw( wp_unslash( $_SERVER['REQUEST_URI'] ) ) : '/';
		$path = wp_parse_url( $uri, PHP_URL_PATH );
		return is_string( $path ) && '' !== $path ? rawurldecode( $path ) : '/';
	}

	/**
	 * Who is signed in, when the admin chose to send it and someone is.
	 *
	 * @param array<string, mixed> $settings From Tellfix_Settings::get().
	 * @return array<string, string>|null
	 */
	public static function identity( $settings ) {
		if ( empty( $settings['identify'] ) || ! is_user_logged_in() ) {
			return null;
		}
		$user = wp_get_current_user();
		return array(
			'id'    => (string) $user->ID,
			'email' => (string) $user->user_email,
			'name'  => (string) $user->display_name,
		);
	}

	/**
	 * The line that tells the widget who is signed in. JSON_HEX_TAG keeps a
	 * name such as "</script>" from ending the script early, and JSON_HEX_AMP
	 * keeps "&" from reading as an entity. If the widget's script was blocked,
	 * the line does nothing rather than throw.
	 *
	 * @param array<string, string> $identity From identity().
	 * @return string
	 */
	public static function identify_script( $identity ) {
		return 'window.Tellfix && window.Tellfix.identify(' . wp_json_encode( $identity, JSON_HEX_TAG | JSON_HEX_AMP ) . ');';
	}
}
