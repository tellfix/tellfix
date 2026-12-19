<?php
/**
 * A fake WordPress for the plugin's tests: one saved option, one signed-in
 * user (or none), and the query the page is for. The script printers mirror
 * WordPress's own (wp_sanitize_script_attributes() and
 * wp_get_inline_script_tag() in wp-includes/script-loader.php): every
 * attribute value through esc_attr(), the inline script as it is.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;

abstract class TestCase extends \PHPUnit\Framework\TestCase {

	use MockeryPHPUnitIntegration;

	/** @var mixed The saved tellfix_settings option; null when never saved. */
	protected $option = null;

	/** @var object|null The signed-in user. */
	protected $user = null;

	/** @var array{singular: bool, home: bool, id: int} The main query. */
	protected $query = array(
		'singular' => false,
		'home'     => false,
		'id'       => 0,
	);

	/** @var array<int, array{string, string, string}> add_settings_error() calls. */
	protected $errors = array();

	/** @var string The home URL. */
	protected $home = 'https://example.com';

	protected function setUp(): void {
		parent::setUp();
		Monkey\setUp();
		Functions\stubEscapeFunctions();
		Functions\stubTranslationFunctions();

		$_SERVER['REQUEST_URI'] = '/';

		Functions\when( 'get_option' )->alias(
			function ( $name, $fallback = false ) {
				return 'tellfix_settings' === $name && null !== $this->option ? $this->option : $fallback;
			}
		);
		Functions\when( 'wp_unslash' )->alias( 'stripslashes' );
		Functions\when( 'sanitize_text_field' )->alias(
			function ( $value ) {
				// The parts of WordPress's that matter here: no tags, no line breaks, trimmed.
				return trim( preg_replace( '/[\r\n\t ]+/', ' ', strip_tags( (string) $value ) ) );
			}
		);
		Functions\when( 'add_settings_error' )->alias(
			function ( $setting, $code, $message ) {
				$this->errors[] = array( $setting, $code, $message );
			}
		);
		Functions\when( 'wp_roles' )->justReturn(
			new class() {
				public function get_names() {
					return array(
						'administrator' => 'Administrator',
						'editor'        => 'Editor',
						'subscriber'    => 'Subscriber',
					);
				}
			}
		);
		Functions\when( 'is_user_logged_in' )->alias(
			function () {
				return null !== $this->user;
			}
		);
		Functions\when( 'wp_get_current_user' )->alias(
			function () {
				return $this->user ? $this->user : (object) array(
					'ID'           => 0,
					'roles'        => array(),
					'user_email'   => '',
					'display_name' => '',
				);
			}
		);
		Functions\when( 'is_singular' )->alias(
			function () {
				return $this->query['singular'];
			}
		);
		Functions\when( 'is_home' )->alias(
			function () {
				return $this->query['home'];
			}
		);
		Functions\when( 'get_queried_object_id' )->alias(
			function () {
				return $this->query['id'];
			}
		);
		Functions\when( 'wp_parse_url' )->alias(
			function ( $url, $component = -1 ) {
				return parse_url( $url, $component );
			}
		);
		// WordPress leaves a path that starts with "/" as it is.
		Functions\when( 'esc_url_raw' )->returnArg();
		Functions\when( 'home_url' )->alias(
			function () {
				return $this->home;
			}
		);
		Functions\when( 'wp_print_script_tag' )->alias(
			function ( $attributes ) {
				$html = '';
				foreach ( $attributes as $name => $value ) {
					$html .= is_bool( $value ) ? ( $value ? ' ' . esc_attr( $name ) : '' ) : sprintf( ' %s="%s"', esc_attr( $name ), esc_attr( $value ) );
				}
				echo "<script{$html}></script>\n";
			}
		);
		Functions\when( 'wp_print_inline_script_tag' )->alias(
			function ( $data ) {
				echo "<script>{$data}</script>\n";
			}
		);
		Functions\when( 'checked' )->alias(
			function ( $checked, $current = true, $display = true ) {
				return (string) $checked === (string) $current ? " checked='checked'" : '';
			}
		);
		Functions\when( 'selected' )->alias(
			function ( $selected, $current = true, $display = true ) {
				return (string) $selected === (string) $current ? " selected='selected'" : '';
			}
		);
	}

	protected function tearDown(): void {
		Monkey\tearDown();
		parent::tearDown();
	}

	/**
	 * Saves settings as the settings page would: through sanitize().
	 *
	 * @param array<string, mixed> $form The submitted form.
	 */
	protected function save( array $form ): void {
		$this->option = \Tellfix_Settings::sanitize( $form );
	}

	/**
	 * Signs a user in.
	 *
	 * @param string[] $roles Their roles.
	 * @param string   $name  Their display name.
	 */
	protected function sign_in( array $roles = array( 'subscriber' ), string $name = 'Ada Lovelace' ): void {
		$this->user = (object) array(
			'ID'           => 7,
			'roles'        => $roles,
			'user_email'   => 'ada@example.com',
			'display_name' => $name,
		);
	}

	/**
	 * What a footer hook prints.
	 *
	 * @param string $context "front_end" or "admin_area".
	 */
	protected function footer( string $context = 'front_end' ): string {
		ob_start();
		\Tellfix_Output::print_for( $context );
		return (string) ob_get_clean();
	}
}
