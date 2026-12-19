<?php
/**
 * The settings page's own logic: the origin it shows, and the identify box
 * with its warning.
 *
 * @package Tellfix
 */

namespace Tellfix\Tests;

final class AdminTest extends TestCase {

	/**
	 * @dataProvider homes
	 */
	public function test_shows_the_origin_browsers_send( string $home, string $origin ): void {
		$this->home = $home;
		$this->assertSame( $origin, \Tellfix_Admin::site_origin() );
	}

	/** @return array<string, array{string, string}> */
	public function homes(): array {
		return array(
			'a plain site'       => array( 'https://example.com', 'https://example.com' ),
			'a subdirectory'     => array( 'https://example.com/blog/', 'https://example.com' ),
			'a port'             => array( 'http://localhost:8080/wp', 'http://localhost:8080' ),
			'capitals'           => array( 'https://Staging.Example.com', 'https://staging.example.com' ),
			'not a URL'          => array( 'nonsense', '' ),
		);
	}

	public function test_the_origin_field_says_where_to_add_it(): void {
		$this->home = 'https://shop.example.com/';
		ob_start();
		\Tellfix_Admin::render_origin();
		$out = (string) ob_get_clean();
		$this->assertStringContainsString( '<code>https://shop.example.com</code>', $out );
		$this->assertStringContainsString( 'Settings &gt; Domains', $out );
		$this->assertStringContainsString( 'href="https://app.tellfix.app/"', $out );
	}

	public function test_the_identify_box_starts_unticked_beside_the_cache_warning(): void {
		ob_start();
		\Tellfix_Admin::render_identify();
		$out = (string) ob_get_clean();
		$this->assertStringContainsString( 'name="tellfix_settings[identify]"', $out );
		$this->assertStringNotContainsString( 'checked', $out );
		$this->assertStringContainsString( 'Page caches:', $out );
	}

	public function test_the_identify_box_shows_when_it_is_on(): void {
		$this->save( array( 'identify' => '1' ) );
		ob_start();
		\Tellfix_Admin::render_identify();
		$this->assertStringContainsString( "checked='checked'", (string) ob_get_clean() );
	}

	public function test_the_key_field_escapes_its_value(): void {
		$this->option = array( 'project_key' => '"><b>' );
		ob_start();
		\Tellfix_Admin::render_project_key();
		$out = (string) ob_get_clean();
		$this->assertStringContainsString( 'value="&quot;&gt;&lt;b&gt;"', $out );
		$this->assertStringNotContainsString( '<b>', $out );
	}
}
